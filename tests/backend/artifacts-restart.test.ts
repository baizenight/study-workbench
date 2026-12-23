import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';
import { createWorkbenchHarness } from '../helpers/workbench-harness';

const FIXTURES_DIR = path.resolve(process.cwd(), 'tests/fixtures/drawings');

async function loadFixture(name: string): Promise<string> {
  return readFile(path.join(FIXTURES_DIR, name), 'utf8');
}

describe('产物文件跨重启持久化与导出/打开', () => {
  const tempDirs: string[] = [];
  const harnesses: Awaited<ReturnType<typeof createWorkbenchHarness>>[] = [];

  afterEach(async () => {
    for (const harness of harnesses.splice(0)) {
      await harness.dispose();
    }
    for (const dir of tempDirs.splice(0)) {
      await removeTempDir(dir);
    }
  });

  it('四类绘图与 Markdown 保存后重启仍可列出、读取并导出打开', async () => {
    const exportDir = await createTempDir();
    tempDirs.push(exportDir);
    const exportPath = path.join(exportDir, '导出-Mermaid.mmd');
    const harness = await createWorkbenchHarness(undefined, { artifactExportPath: exportPath });
    harnesses.push(harness);

    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam');
    expect(workspace).toBeDefined();
    const scope = { mode: 'exam', workspaceId: workspace!.id } as const;

    const savedMermaid = await harness.api.saveArtifact({
      ...scope,
      title: '解题流程',
      kind: 'mermaid',
      content: await loadFixture('mermaid.mmd')
    });
    expect(savedMermaid.artifact).toMatchObject({
      fileName: '解题流程.mmd',
      title: '解题流程',
      kind: 'mermaid'
    });

    const savedSvg = await harness.api.saveArtifact({
      ...scope,
      title: '几何示意 SVG',
      kind: 'svg',
      content: await loadFixture('sample.svg')
    });
    const savedFunction = await harness.api.saveArtifact({
      ...scope,
      title: '函数图样例',
      kind: 'function',
      content: await loadFixture('function.json')
    });
    const savedGeometry = await harness.api.saveArtifact({
      ...scope,
      title: '几何图样例',
      kind: 'geometry',
      content: await loadFixture('geometry.json')
    });
    const savedMarkdown = await harness.api.saveArtifact({
      ...scope,
      title: '导数复习笔记',
      kind: 'markdown',
      content: '# 导数\n\n```mermaid\n' + (await loadFixture('mermaid.mmd')) + '```\n'
    });

    expect(savedSvg.artifact.kind).toBe('svg');
    expect(savedFunction.artifact.fileName).toBe('函数图样例.function.json');
    expect(savedGeometry.artifact.fileName).toBe('几何图样例.geometry.json');
    expect(savedMarkdown.artifact.fileName).toBe('导数复习笔记.md');

    const beforeRestart = await harness.api.listArtifacts(scope);
    expect(beforeRestart.artifacts).toHaveLength(5);

    await harness.restart();

    const afterRestart = await harness.api.listArtifacts(scope);
    expect(afterRestart.artifacts.map((item) => item.fileName).sort()).toEqual(
      ['函数图样例.function.json', '几何图样例.geometry.json', '几何示意-SVG.svg', '导数复习笔记.md', '解题流程.mmd'].sort()
    );

    const reopenedMermaid = await harness.api.readArtifact({
      ...scope,
      fileName: '解题流程.mmd'
    });
    expect(reopenedMermaid.artifact.kind).toBe('mermaid');
    expect(reopenedMermaid.content).toContain('flowchart');
    const reopenedFunction = await harness.api.readArtifact({
      ...scope,
      fileName: '函数图样例.function.json'
    });
    expect(JSON.parse(reopenedFunction.content)).toMatchObject({ expressions: expect.any(Array) });

    const exported = await harness.api.exportArtifact({ ...scope, fileName: '解题流程.mmd' });
    expect(exported).toEqual({ exported: true });
    expect(harness.artifactExportCalls).toEqual([
      { defaultFileName: '解题流程.mmd', destinationPath: exportPath }
    ]);
    expect(await readFile(exportPath, 'utf8')).toBe((await loadFixture('mermaid.mmd')).trim());

    await harness.api.openArtifact({ ...scope, fileName: '解题流程.mmd' });
    const openCall = harness.shellCalls.find((call) => call.action === 'open');
    expect(openCall?.path).toBe(
      path.join(harness.dataRoot, 'workspaces', 'exam', workspace!.id, 'artifacts', '解题流程.mmd')
    );
  });

  it('导出对话框取消时保持产物不变且不调用写入', async () => {
    const harness = await createWorkbenchHarness();
    harnesses.push(harness);
    const workspace = (await harness.api.getSnapshot()).workspaces.find(
      (item) => item.mode === 'exam'
    )!;
    const scope = { mode: 'exam', workspaceId: workspace.id } as const;
    await harness.api.saveArtifact({
      ...scope,
      title: '笔记',
      kind: 'markdown',
      content: '# 内容'
    });

    await expect(
      harness.api.exportArtifact({ ...scope, fileName: '笔记.md' })
    ).resolves.toEqual({ exported: false });
    expect(harness.artifactExportCalls).toEqual([
      { defaultFileName: '笔记.md', destinationPath: null }
    ]);
  });
});
