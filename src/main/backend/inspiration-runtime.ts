import { AgentRuntimeError } from './agent-runtime';
import type { WorkbenchStore } from './workbench-store';
import type { PresetStore } from './preset-store';
import type { TimerStore } from './timer-store';
import { resolveInspirationSource } from './inspiration-source';
import type { InspirationModelResolution } from './inspiration-service';
import type { InspirationModelConfig } from './inspiration-model-client';
import type { InspirationSource } from '../../shared/inspiration';

/** 复用默认 BYOK 模型配置与凭据解析；无可用模型时转为可读的配置引导。 */
export function createInspirationModelResolver(
  workbenchStore: Pick<WorkbenchStore, 'resolveChatModel'>
): () => Promise<InspirationModelResolution> {
  return async () => {
    try {
      const model = await workbenchStore.resolveChatModel(null);
      const config: InspirationModelConfig = {
        configId: model.configId,
        name: model.name,
        providerTemplateId: model.providerTemplateId,
        baseUrl: model.baseUrl,
        model: model.model,
        apiKey: model.apiKey
      };
      return { status: 'model', model: config };
    } catch (error) {
      if (error instanceof AgentRuntimeError && error.code === 'model-config') {
        return { status: 'unavailable', message: error.message };
      }
      return {
        status: 'unavailable',
        message: '无法读取默认模型配置，请先在「个人 → 模型设置」中检查后重试'
      };
    }
  };
}

export interface InspirationSourceResolverDeps {
  dataRoot: string;
  timerStore: Pick<TimerStore, 'getTimerSnapshot'>;
  presetStore: Pick<PresetStore, 'getPreset'>;
  now?: () => Date;
  onWarning?: (warning: string) => void;
}

export function createInspirationSourceResolver(
  deps: InspirationSourceResolverDeps
): () => Promise<InspirationSource> {
  return () =>
    resolveInspirationSource({
      dataRoot: deps.dataRoot,
      getTimerSnapshot: () => deps.timerStore.getTimerSnapshot(),
      getPreset: (id) => deps.presetStore.getPreset(id),
      ...(deps.now ? { now: deps.now } : {}),
      ...(deps.onWarning ? { onWarning: deps.onWarning } : {})
    });
}
