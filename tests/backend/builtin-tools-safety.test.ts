import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_TOOL_NAMES,
  createBuiltinTools,
  type ArtifactToolStore
} from '../../src/main/backend/builtin-tools';
import { ALL_TOOL_PERMISSIONS } from '../../src/shared/tool-permissions';

const SCOPE = { mode: 'exam', workspaceId: 'workspace-1' } as const;

function makeStore(): ArtifactToolStore & { save: ReturnType<typeof vi.fn> } {
  return {
    save: vi.fn(async (_scope, input) => ({
      artifact: {
        fileName: `${input.title}.md`,
        title: input.title,
        kind: input.kind,
        sizeBytes: input.content.length,
        updatedAt: '2026-12-23T00:00:00.000Z'
      },
      snapshot: { artifacts: [] }
    }))
  };
}

describe('内置绘图与产物工具安全边界', () => {
  it('draw_svg 拒绝实体编码脚本链接等绕过向量', async () => {
    const tools = createBuiltinTools({ scope: SCOPE, permissions: ALL_TOOL_PERMISSIONS });
    const drawSvg = tools.find((tool) => tool.name === BUILTIN_TOOL_NAMES.drawSvg)!;
    expect(drawSvg).toBeDefined();
    await expect(
      drawSvg.execute({
        source: '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript&#58;alert(1)"><text>x</text></a></svg>'
      })
    ).rejects.toThrow(/SVG/);
  });

  it('draw_svg 仍接受安全自包含 SVG', async () => {
    const tools = createBuiltinTools({ scope: SCOPE, permissions: ALL_TOOL_PERMISSIONS });
    const drawSvg = tools.find((tool) => tool.name === BUILTIN_TOOL_NAMES.drawSvg)!;
    const result = await drawSvg.execute({
      source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="none" stroke="currentColor"/></svg>'
    });
    expect(result.displayMarkdown).toContain('```svg');
  });

  it('save_artifact 拒绝超过 120 字的标题且不调用产物仓库', async () => {
    const store = makeStore();
    const tools = createBuiltinTools({
      scope: SCOPE,
      permissions: ALL_TOOL_PERMISSIONS,
      artifactStore: store
    });
    const saveArtifact = tools.find((tool) => tool.name === BUILTIN_TOOL_NAMES.saveArtifact)!;
    await expect(
      saveArtifact.execute({
        title: 'a'.repeat(121),
        kind: 'markdown',
        content: '内容'
      })
    ).rejects.toThrow(/120/);
    expect(store.save).not.toHaveBeenCalled();
  });
});
