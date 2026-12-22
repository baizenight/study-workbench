import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DigestInput } from '../../src/main/backend/digest';
import { DigestCancelledError } from '../../src/main/backend/digest/errors';
import { buildDigestMetadata } from '../../src/main/backend/digest/metadata';
import { createLocalDigestProcessors } from '../../src/main/backend/digest/local-processors';
import { SafeStoreFs } from '../../src/main/backend/safe-fs';
import type { LibraryScopeRequest } from '../../src/shared/contract';
import type { LibraryEntry } from '../../src/shared/library';
import { createWorkbenchHarness, type WorkbenchHarness } from '../helpers/workbench-harness';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);
const FIXTURE_DIR = path.resolve(__dirname, '../fixtures/digest');

async function readFixture(name: string): Promise<Uint8Array> {
  return new Uint8Array(await fs.readFile(path.join(FIXTURE_DIR, name)));
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  label = '条件',
  timeout = 8000
): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeout) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
  throw new Error(`等待${label}超时`);
}

async function waitForSettled(harness: WorkbenchHarness, scope: LibraryScopeRequest) {
  let latest = await harness.api.getLibrary(scope);
  await waitFor(async () => {
    latest = await harness.api.getLibrary(scope);
    return latest.entries.every((entry) => entry.digest.status !== 'digesting');
  }, '资料消化结束');
  return latest;
}

function entryByType(entries: readonly LibraryEntry[], type: string): LibraryEntry {
  const entry = entries.find((item) => item.type === type);
  if (!entry) throw new Error(`缺少类型为 ${type} 的资料条目`);
  return entry;
}

describe('本地消化元数据', () => {
  it('提取正文首段作为简短说明，并从标题与标题层级提取关键词', () => {
    const markdown = [
      '# 线性代数讲义',
      '',
      '> 第 1 页',
      '',
      '## 矩阵与行列式',
      '',
      '本讲义介绍矩阵运算、行列式与特征值的基础知识。',
      '',
      '| 名称 | 含义 |',
      '| --- | --- |',
      '| 矩阵 | 数表 |',
      '',
      '$$A = B$$',
      ''
    ].join('\n');
    const meta = buildDigestMetadata(markdown, '线性代数讲义');
    expect(meta.summary).toContain('本讲义介绍矩阵运算');
    expect(meta.summary.length).toBeLessThanOrEqual(120);
    expect(meta.keywords.length).toBeGreaterThanOrEqual(2);
    expect(meta.keywords.length).toBeLessThanOrEqual(8);
    expect(meta.keywords).toContain('线性代数讲义');
    expect(meta.keywords).toContain('矩阵与行列式');
    for (const keyword of meta.keywords) {
      expect(keyword.length).toBeGreaterThan(0);
      expect(keyword.length).toBeLessThanOrEqual(30);
    }
  });

  it('没有正文段落时回退到标题与章节名，关键词仍非空', () => {
    const meta = buildDigestMetadata('# 课程笔记\n\n## 第一章\n\n### 极限\n', '课程笔记');
    expect(meta.summary).toContain('课程笔记');
    expect(meta.summary.length).toBeGreaterThan(0);
    expect(meta.keywords.length).toBeGreaterThan(0);
    expect(meta.keywords[0]).toBe('课程笔记');
  });

  it('去除 Markdown 标记与图片/定位占位文本，不产生空关键词', () => {
    const meta = buildDigestMetadata(
      [
        '# 物理',
        '',
        '> 图片位置：第 2 页 · 第 1 张（2×2）',
        '',
        '## 牛顿定律',
        '',
        '**力**等于质量乘以加速度：$F = ma$。'
      ].join('\n'),
      '物理'
    );
    expect(meta.summary).toContain('力等于质量乘以加速度');
    expect(meta.summary).not.toContain('图片位置');
    expect(meta.keywords).toContain('物理');
    expect(meta.keywords).toContain('牛顿定律');
    expect(meta.keywords.every((keyword) => keyword.trim().length > 0)).toBe(true);
  });
});

describe('本地消化器注册表', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await createTempDir('study-workbench-local-digest-');
  });

  afterEach(async () => {
    await removeTempDir(tempDir);
  });

  it('只注册 txt/md/pdf/pptx 四类本地消化器，其余类型保持未接入', () => {
    const processors = createLocalDigestProcessors();
    expect(Object.keys(processors).sort()).toEqual(['md', 'pdf', 'pptx', 'txt']);
    expect(processors.image).toBeUndefined();
    expect(processors.audio).toBeUndefined();
    expect(processors.video).toBeUndefined();
  });

  it('TXT 消化器读取源文件生成结构化 Markdown 与元数据且不修改源文件', async () => {
    const sourcePath = path.join(tempDir, '笔记.txt');
    const sourceText = [
      '第一章 函数与极限',
      '',
      '函数是描述变量之间依赖关系的基本概念。',
      '',
      '名称\t符号\t说明',
      '极限\tlim\t描述趋近过程',
      '连续\tC\t描述无间断',
      '',
      '1. 理解极限定义',
      '2. 掌握连续性判定',
      '',
      'f(x) = x^2 + 1'
    ].join('\n');
    const original = utf8(sourceText);
    await fs.writeFile(sourcePath, original);
    const safeFs = new SafeStoreFs(tempDir);
    const input: DigestInput = {
      sourceId: 'entry-1',
      title: '笔记',
      fileName: '笔记.txt',
      extension: '.txt',
      type: 'txt',
      sourcePath,
      readSource: (options) => safeFs.readFileBytes(['笔记.txt'], { signal: options?.signal })
    };
    const processors = createLocalDigestProcessors();
    const controller = new AbortController();
    const result = await processors.txt!.digest(input, {
      signal: controller.signal,
      timeoutMs: 5000
    });
    expect(result.markdown).toContain('# 笔记');
    expect(result.markdown).toContain('## 第一章 函数与极限');
    expect(result.markdown).toContain('| 名称 | 符号 | 说明 |');
    expect(result.markdown).toContain('| 极限 | lim | 描述趋近过程 |');
    expect(result.markdown).toContain('$$\nf(x) = x^2 + 1\n$$');
    expect(result.summary).toBeTruthy();
    expect(result.keywords?.length).toBeGreaterThan(0);
    expect(new Uint8Array(await fs.readFile(sourcePath))).toEqual(original);

    controller.abort();
    await expect(
      processors.txt!.digest(input, { signal: controller.signal, timeoutMs: 5000 })
    ).rejects.toBeInstanceOf(DigestCancelledError);
    await expect(processors.txt!.digest(input, { signal: controller.signal, timeoutMs: 5000 })).rejects.toThrow(
      /消化已取消/
    );
  });

  it('缺少安全读取入口时拒绝自行读取源文件路径', async () => {
    const sourcePath = path.join(tempDir, '无入口.txt');
    await fs.writeFile(sourcePath, '内容');
    await expect(
      createLocalDigestProcessors().txt!.digest({
        sourceId: 'entry-no-reader',
        title: '无入口',
        fileName: '无入口.txt',
        extension: '.txt',
        type: 'txt',
        sourcePath
      })
    ).rejects.toThrow(/安全读取入口/);
  });

  it('MD 消化器保留标题层级、表格、公式与图片语法', async () => {
    const sourcePath = path.join(tempDir, '讲义.md');
    await fs.writeFile(
      sourcePath,
      [
        '# 高等数学',
        '',
        '## 导数',
        '',
        '| 函数 | 导数 |',
        '| --- | --- |',
        '| $x^2$ | $2x$ |',
        '',
        '$$\\int_0^1 x^2 dx = 1/3$$',
        '',
        '![示意图](images/derivative.png)'
      ].join('\r\n'),
      'utf8'
    );
    const safeFs = new SafeStoreFs(tempDir);
    const result = await createLocalDigestProcessors().md!.digest({
      sourceId: 'entry-2',
      title: '讲义',
      fileName: '讲义.md',
      extension: '.md',
      type: 'md',
      sourcePath,
      readSource: (options) => safeFs.readFileBytes(['讲义.md'], { signal: options?.signal })
    });
    expect(result.markdown).toContain('# 高等数学');
    expect(result.markdown).toContain('## 导数');
    expect(result.markdown).toContain('| 函数 | 导数 |');
    expect(result.markdown).toContain('$$\\int_0^1 x^2 dx = 1/3$$');
    expect(result.markdown).toContain('![示意图](images/derivative.png)');
    expect(result.markdown.endsWith('\n')).toBe(true);
    expect(result.markdown).not.toContain('\r');
  });
});

describe('资料库本地消化集成（测试夹具）', () => {
  let harness: WorkbenchHarness | null = null;

  beforeEach(async () => {
    harness = null;
  });

  afterEach(async () => {
    if (harness) {
      await harness.dispose();
      harness = null;
    }
  });

  it('导入 TXT/MD/PDF/PPTX 后自动完成消化，源文件不变、索引更新、可重新消化', async () => {
    harness = await createWorkbenchHarness(undefined, {
      digestProcessors: createLocalDigestProcessors()
    });
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const libraryDir = path.join(harness.dataRoot, 'workspaces', 'exam', workspace.id, 'library');

    const files = [
      { name: '学习笔记.txt', bytes: await readFixture('sample-notes.txt') },
      { name: '复习大纲.md', bytes: await readFixture('sample-notes.md') },
      { name: '线性代数讲义.pdf', bytes: await readFixture('sample-text.pdf') },
      { name: '几何课件.pptx', bytes: await readFixture('sample-slides.pptx') }
    ];
    const imported = await harness.api.importLibraryFiles({ ...scope, files });
    expect(imported.importedIds).toHaveLength(4);
    expect(imported.skipped).toHaveLength(0);
    expect(
      imported.snapshot.entries.every((entry) => entry.digest.status === 'digesting')
    ).toBe(true);

    const settled = await waitForSettled(harness, scope);
    expect(settled.entries).toHaveLength(4);
    for (const entry of settled.entries) {
      expect(entry.digest.status, `${entry.title}: ${entry.digest.error ?? ''}`).toBe('done');
      expect(entry.digest.summary).toBeTruthy();
      expect(entry.digest.keywords?.length).toBeGreaterThan(0);

      const sourceFile = path.join(libraryDir, 'sources', entry.id, entry.fileName);
      const original = files.find((file) => file.name === entry.fileName)!;
      expect(await fs.readFile(sourceFile)).toEqual(Buffer.from(original.bytes));

      const content = await harness.api.readLibraryDigest({
        ...scope,
        entryId: entry.id
      });
      expect(content.markdown.startsWith('# ')).toBe(true);
      const artifactPath = path.join(libraryDir, 'digested', `${entry.id}.md`);
      expect(await fs.readFile(artifactPath, 'utf8')).toBe(content.markdown);
    }

    const txtEntry = entryByType(settled.entries, 'txt');
    const mdEntry = entryByType(settled.entries, 'md');
    const pdfEntry = entryByType(settled.entries, 'pdf');
    const pptxEntry = entryByType(settled.entries, 'pptx');

    const txtDigest = await harness.api.readLibraryDigest({ ...scope, entryId: txtEntry.id });
    expect(txtDigest.markdown).toContain('| ');
    expect(txtDigest.markdown).toContain('$');

    const mdDigest = await harness.api.readLibraryDigest({ ...scope, entryId: mdEntry.id });
    expect(mdDigest.markdown).toMatch(/^## /m);
    expect(mdDigest.markdown).toContain('$$');

    const pdfDigest = await harness.api.readLibraryDigest({ ...scope, entryId: pdfEntry.id });
    expect(pdfDigest.markdown).toContain('> 第 1 页');
    expect(pdfDigest.markdown).toContain('> 第 2 页');
    expect(pdfDigest.markdown).toContain('> 第 3 页');
    expect(pdfDigest.markdown).toContain('| ');
    expect(pdfDigest.markdown).toMatch(/\$\$[\s\S]*\$\$/);
    expect(pdfDigest.markdown).toContain('图片位置：第 3 页');
    expect(pdfDigest.markdown).toContain('线性代数');

    const pptxDigest = await harness.api.readLibraryDigest({
      ...scope,
      entryId: pptxEntry.id
    });
    expect(pptxDigest.markdown).toContain('## 第 1 页幻灯片');
    expect(pptxDigest.markdown).toContain('## 第 3 页幻灯片');
    expect(pptxDigest.markdown).toContain('| ');
    expect(pptxDigest.markdown).toMatch(/\$\$[\s\S]*\$\$/);
    expect(pptxDigest.markdown).toContain('E = mc^2');
    expect(pptxDigest.markdown).toContain('\\frac{a}{b}');
    expect(pptxDigest.markdown).not.toContain('mc2');
    expect(pptxDigest.markdown).toContain('图片位置：第 3 页幻灯片');

    const index = await harness.api.readLibraryIndex(scope);
    expect(index.markdown).toContain('简短说明：');
    expect(index.markdown).not.toContain('简短说明：暂无');
    expect(index.markdown).toContain('关键词：');
    expect(index.markdown).not.toContain('关键词：暂无');
    for (const entry of settled.entries) {
      expect(index.markdown).toContain(`sources/${entry.id}/`);
      expect(index.markdown).toContain(`digested/${entry.id}.md`);
    }

    const beforeRetry = pdfDigest.markdown;
    const retried = await harness.api.retryLibraryDigest({ ...scope, entryId: pdfEntry.id });
    expect(retried.entries.find((entry) => entry.id === pdfEntry.id)?.digest.status).toBe(
      'digesting'
    );
    const settledAfterRetry = await waitForSettled(harness, scope);
    expect(settledAfterRetry.entries.find((entry) => entry.id === pdfEntry.id)?.digest.status).toBe(
      'done'
    );
    const regenerated = await harness.api.readLibraryDigest({ ...scope, entryId: pdfEntry.id });
    expect(regenerated.markdown).toBe(beforeRetry);
  });

  it('扫描无文字层 PDF 明确失败且原因可读，重试后可恢复为失败可重试状态', async () => {
    harness = await createWorkbenchHarness(undefined, {
      digestProcessors: createLocalDigestProcessors()
    });
    const snapshot = await harness.api.getSnapshot();
    const workspace = snapshot.workspaces.find((item) => item.mode === 'exam')!;
    const scope: LibraryScopeRequest = { mode: 'exam', workspaceId: workspace.id };
    const imported = await harness.api.importLibraryFiles({
      ...scope,
      files: [{ name: '扫描讲义.pdf', bytes: await readFixture('scan-no-text.pdf') }]
    });
    const settled = await waitForSettled(harness, scope);
    const entry = settled.entries[0]!;
    expect(entry.id).toBe(imported.importedIds[0]);
    expect(entry.digest.status).toBe('failed');
    expect(entry.digest.error).toContain('文字层');
    expect(entry.digest.error).toContain('OCR');

    await harness.api.retryLibraryDigest({ ...scope, entryId: entry.id });
    const retried = await waitForSettled(harness, scope);
    expect(retried.entries[0]?.digest.status).toBe('failed');
    expect(retried.entries[0]?.digest.error).toContain('文字层');
  });
});
