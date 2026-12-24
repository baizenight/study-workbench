import { ChatService, type ChatServiceOptions } from '../../src/main/backend/chat-service';
import { createDefaultModeRegistry } from '../../src/main/backend/mode-runtime';
import type { ThreadRepository } from '../../src/main/backend/thread-repository';
import type { ChatScope, ChatSnapshot, ChatThreadState } from '../../src/shared/chat';
import {
  EXAM_SCOPE,
  MemoryThreadRepository,
  createClock,
  createControllableRuntime,
  createEventRecorder,
  createIdGenerator,
  type ControllableRuntime,
  type EventRecorder
} from './chat-harness';

/**
 * ticket 19 专用轻量 harness：在既有 createChatHarness 的装配方式上补充
 * attachmentStore 与 resolveDossier 两个 ChatServiceOptions 端口（不改动共享 helper）。
 */
export interface Ticket19HarnessOptions {
  repository?: ThreadRepository;
  runtime?: ControllableRuntime;
  scope?: ChatScope;
  resolveWorkspace?: ChatServiceOptions['resolveWorkspace'];
  resolveModel?: ChatServiceOptions['resolveModel'];
  resolvePreset?: ChatServiceOptions['resolvePreset'];
  resolveLibrary?: ChatServiceOptions['resolveLibrary'];
  attachmentStore?: ChatServiceOptions['attachmentStore'];
  resolveDossier?: ChatServiceOptions['resolveDossier'];
  makeId?: () => string;
  now?: () => string;
  onWarning?: (warning: string) => void;
}

export interface Ticket19Harness {
  readonly scope: ChatScope;
  readonly service: ChatService;
  readonly repository: ThreadRepository;
  readonly runtime: ControllableRuntime;
  readonly events: EventRecorder;
  readonly warnings: string[];
  getSnapshot(scope?: ChatScope): Promise<ChatSnapshot>;
  storedState(scope?: ChatScope): Promise<ChatThreadState>;
  dispose(): Promise<void>;
}

export function createTicket19Harness(options: Ticket19HarnessOptions = {}): Ticket19Harness {
  const scope = options.scope ?? EXAM_SCOPE;
  const runtime = options.runtime ?? createControllableRuntime();
  const repository = options.repository ?? new MemoryThreadRepository();
  const events = createEventRecorder();
  const warnings: string[] = [];
  const service = new ChatService({
    repository,
    modes: createDefaultModeRegistry({ examExecutor: runtime }),
    resolveWorkspace: options.resolveWorkspace ?? (() => true),
    makeId: options.makeId ?? createIdGenerator(),
    now: options.now ?? createClock(),
    ...(options.resolveModel ? { resolveModel: options.resolveModel } : {}),
    ...(options.resolvePreset ? { resolvePreset: options.resolvePreset } : {}),
    ...(options.resolveLibrary ? { resolveLibrary: options.resolveLibrary } : {}),
    ...(options.attachmentStore ? { attachmentStore: options.attachmentStore } : {}),
    ...(options.resolveDossier ? { resolveDossier: options.resolveDossier } : {}),
    onStreamEvent: (event) => {
      events.push(event);
    },
    onWarning: (warning) => {
      warnings.push(warning);
      options.onWarning?.(warning);
    }
  });

  let disposed = false;
  return {
    scope,
    service,
    repository,
    runtime,
    events,
    warnings,
    getSnapshot: (targetScope) => service.getSnapshot(targetScope ?? scope),
    storedState: (targetScope) => repository.read(targetScope ?? scope),
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      await service.dispose();
    }
  };
}
