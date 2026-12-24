import { describe, expect, it } from 'vitest';
// 验证脚本使用纯 JS ESM（不在 tsconfig 声明范围内），这里直接导入真实实现做行为测试。
// @ts-expect-error - ????????????
import { exitCodeForEvidence, writeEvidenceDocument } from '../../scripts/lib/explicit-retrieval-verify/evidence.mjs';

interface TestEvidence {
  ok: boolean;
  diagnostics: {
    exceptions: unknown[];
    consoleErrors: unknown[];
    logErrors: unknown[];
    dialogs: unknown[];
    errors: string[];
  };
}

function createEvidence(): TestEvidence {
  return {
    ok: true,
    diagnostics: {
      exceptions: [],
      consoleErrors: [],
      logErrors: [],
      dialogs: [],
      errors: []
    }
  };
}

describe('显式检索真机证据写入语义', () => {
  it('写入成功时保持 ok 并返回退出码 0', async () => {
    const evidence = createEvidence();
    const directories: string[] = [];
    const writes: Array<{ path: string; content: string }> = [];
    const result = await writeEvidenceDocument({
      evidence,
      evidencePath: 'docs/ui/explicit-retrieval-evidence.json',
      log: () => undefined,
      mkdirImpl: async (directory: string) => {
        directories.push(directory);
      },
      writeFileImpl: async (filePath: string, content: string) => {
        writes.push({ path: filePath, content });
      }
    });
    expect(result.ok).toBe(true);
    expect(evidence.ok).toBe(true);
    expect(directories).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.content.endsWith('\n')).toBe(true);
    expect(JSON.parse(writes[0]!.content)).toEqual(evidence);
    expect(exitCodeForEvidence(evidence)).toBe(0);
  });

  it('写入失败时把 ok 置为 false、记录可读 errors，并返回非零退出码', async () => {
    const evidence = createEvidence();
    const logs: string[] = [];
    const result = await writeEvidenceDocument({
      evidence,
      evidencePath: 'docs/ui/explicit-retrieval-evidence.json',
      log: (...parts: unknown[]) => {
        logs.push(parts.map(String).join(' '));
      },
      mkdirImpl: async () => undefined,
      writeFileImpl: async () => {
        throw new Error('磁盘空间不足');
      }
    });
    expect(result.ok).toBe(false);
    expect(evidence.ok).toBe(false);
    expect(evidence.diagnostics.errors).toHaveLength(1);
    expect(evidence.diagnostics.errors[0]).toContain('证据 JSON 写入失败');
    expect(evidence.diagnostics.errors[0]).toContain('磁盘空间不足');
    expect(exitCodeForEvidence(evidence)).toBe(1);
    expect(logs.join('\n')).toContain('证据 JSON 写入失败');
  });
});
