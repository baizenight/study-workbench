import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ArtifactService,
  type ArtifactWorkspaceResolver
} from '../../src/main/backend/artifact-service';
import {
  MAX_ARTIFACT_FILE_BYTES,
  MAX_ARTIFACT_TITLE_LENGTH,
  type ArtifactKind
} from '../../src/shared/artifacts';
import type { ChatScope } from '../../src/shared/chat';
import { validateDrawingSource } from '../../src/shared/drawings';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

const SCOPE: ChatScope = { mode: 'exam', workspaceId: 'ws-1' };

const VALID_DRAWING_SOURCES: Record<Exclude<ArtifactKind, 'markdown'>, string> = {
  mermaid: 'flowchart TD\n  A[开始] --> B[结束]\n',
  svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="none" stroke="#000"/></svg>',
  function: JSON.stringify({
    expressions: ['x^2'],
    xMin: -5,
    xMax: 5,
    yMin: -5,
    yMax: 10
  }),
  geometry: JSON.stringify({
    points: [
      { id: 'A', x: 0, y: 0, label: 'A' },
      { id: 'B', x: 4, y: 0, label: 'B' },
      { id: 'C', x: 0, y: 3, label: 'C' }
    ],
    segments: [
      { from: 'A', to: 'B' },
      { from: 'B', to: 'C' },
      { from: 'C', to: 'A' }
    ]
  })
};

function workspaceDirFor(dataRoot: string, scope: ChatScope): string {
  return path.join(dataRoot, 'workspaces', scope.mode, scope.workspaceId);
}

function artifactsDirFor(dataRoot: string, scope: ChatScope): string {
  return path.join(workspaceDirFor(dataRoot, scope), 'artifacts');
}

async function createWorkspace(dataRoot: string, scope: ChatScope, withArtifacts = false): Promise<string> {
  const dir = workspaceDirFor(dataRoot, scope);
  await fs.mkdir(withArtifacts ? path.join(dir, 'artifacts') : dir, { recursive: true });
  return dir;
}

function existingWorkspaceResolver(dataRoot: string): ArtifactWorkspaceResolver {
  return async (mode, workspaceId) => {
    const dir = path.join(dataRoot, 'workspaces', mode, workspaceId);
    try {
      const stat = await fs.stat(dir);
      return stat.isDirectory();
    } catch {
      return false;
    }
  };
}

async function makeDirLink(target: string, linkPath: string): Promise<void> {
  await fs.symlink(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

async function removeDirLink(linkPath: string): Promise<void> {
  try {
    await fs.rmdir(linkPath);
  } catch {
    await fs.rm(linkPath, { recursive: true, force: true }).catch(() => undefined);
  }
}

describe('ArtifactService 产物持久化', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const cleanup = cleanups.pop()!;
      await cleanup().catch(() => undefined);
    }
  });

  async function setup(resolverOverride?: ArtifactWorkspaceResolver): Promise<{
    dataRoot: string;
    service: ArtifactService;
    resolver: ArtifactWorkspaceResolver;
  }> {
    const dataRoot = await createTempDir('artifact-service-test-');
    cleanups.push(() => removeTempDir(dataRoot));
    await createWorkspace(dataRoot, SCOPE);
    const resolver = resolverOverride ?? existingWorkspaceResolver(dataRoot);
    const service = new ArtifactService({ dataRoot, resolveWorkspace: resolver });
    return { dataRoot, service, resolver };
  }

  async function tempDir(prefix = 'artifact-outside-'): Promise<string> {
    const dir = await createTempDir(prefix);
    cleanups.push(() => removeTempDir(dir));
    return dir;
  }

  it('保存、列出并读取全部五种产物类型，markdown 原样保存、绘图返回校验后的内容', async () => {
    const { service } = await setup();

    const markdown = '# 二次函数\n\n- 顶点式\n';
    const cases: Array<{ kind: ArtifactKind; title: string; content: string; extension: string }> = [
      { kind: 'markdown', title: '二次函数笔记', content: markdown, extension: '.md' },
      {
        kind: 'mermaid',
        title: '流程图',
        content: VALID_DRAWING_SOURCES.mermaid,
        extension: '.mmd'
      },
      { kind: 'svg', title: '圆形', content: VALID_DRAWING_SOURCES.svg, extension: '.svg' },
      {
        kind: 'function',
        title: '抛物线',
        content: VALID_DRAWING_SOURCES.function,
        extension: '.function.json'
      },
      {
        kind: 'geometry',
        title: '直角三角形',
        content: VALID_DRAWING_SOURCES.geometry,
        extension: '.geometry.json'
      }
    ];

    const savedFiles: Array<{ fileName: string; kind: ArtifactKind; expectedContent: string }> = [];
    for (const item of cases) {
      const saved = await service.save(SCOPE, {
        title: item.title,
        kind: item.kind,
        content: item.content
      });
      expect(saved.artifact.kind).toBe(item.kind);
      expect(saved.artifact.title).toBe(item.title);
      expect(saved.artifact.fileName).toBe(`${item.title}${item.extension}`);
      expect(saved.artifact.sizeBytes).toBeGreaterThan(0);
      expect(Number.isNaN(Date.parse(saved.artifact.updatedAt))).toBe(false);
      expect(saved.snapshot.artifacts.some((a) => a.fileName === saved.artifact.fileName)).toBe(true);
      const expectedContent =
        item.kind === 'markdown'
          ? item.content
          : validateDrawingSource(item.kind, item.content);
      savedFiles.push({ fileName: saved.artifact.fileName, kind: item.kind, expectedContent });
    }

    const snapshot = await service.list(SCOPE);
    expect(snapshot.artifacts).toHaveLength(cases.length);
    expect([...snapshot.artifacts.map((a) => a.kind)].sort()).toEqual(
      [...cases.map((c) => c.kind)].sort()
    );

    for (const saved of savedFiles) {
      const read = await service.read(SCOPE, saved.fileName);
      expect(read.artifact.fileName).toBe(saved.fileName);
      expect(read.artifact.kind).toBe(saved.kind);
      expect(read.content).toBe(saved.expectedContent);
      expect(read.artifact.sizeBytes).toBe(Buffer.byteLength(saved.expectedContent, 'utf8'));
    }
  });

  it('重启后新服务实例仍可列出并读取已保存产物', async () => {
    const { dataRoot, service, resolver } = await setup();
    const first = await service.save(SCOPE, {
      title: '持久笔记',
      kind: 'markdown',
      content: '# 第一行\n内容'
    });
    const second = await service.save(SCOPE, {
      title: '持久流程图',
      kind: 'mermaid',
      content: VALID_DRAWING_SOURCES.mermaid
    });

    const restarted = new ArtifactService({ dataRoot, resolveWorkspace: resolver });
    const snapshot = await restarted.list(SCOPE);
    expect(snapshot.artifacts.map((a) => a.fileName).sort()).toEqual(
      [first.artifact.fileName, second.artifact.fileName].sort()
    );
    expect((await restarted.read(SCOPE, first.artifact.fileName)).content).toBe('# 第一行\n内容');
    expect((await restarted.read(SCOPE, second.artifact.fileName)).content).toBe(
      validateDrawingSource('mermaid', VALID_DRAWING_SOURCES.mermaid)
    );
  });

  it('同名标题冲突时按 -2、-3 递增后缀，不覆盖旧产物', async () => {
    const { dataRoot, service, resolver } = await setup();
    const first = await service.save(SCOPE, { title: '笔记', kind: 'markdown', content: '第一版' });
    const second = await service.save(SCOPE, { title: '笔记', kind: 'markdown', content: '第二版' });
    expect(first.artifact.fileName).toBe('笔记.md');
    expect(second.artifact.fileName).toBe('笔记-2.md');
    expect(second.snapshot.artifacts.map((a) => a.fileName).sort()).toEqual(['笔记-2.md', '笔记.md']);

    const restarted = new ArtifactService({ dataRoot, resolveWorkspace: resolver });
    const third = await restarted.save(SCOPE, { title: '笔记', kind: 'markdown', content: '第三版' });
    expect(third.artifact.fileName).toBe('笔记-3.md');

    expect((await restarted.read(SCOPE, '笔记.md')).content).toBe('第一版');
    expect((await restarted.read(SCOPE, '笔记-2.md')).content).toBe('第二版');
    expect((await restarted.read(SCOPE, '笔记-3.md')).content).toBe('第三版');
  });

  it('中文与非法字符标题被清洗为跨平台安全文件名', async () => {
    const { dataRoot, service } = await setup();
    const sanitized = await service.save(SCOPE, {
      title: '数学 笔记: 第一章?',
      kind: 'markdown',
      content: '# 内容'
    });
    expect(sanitized.artifact.fileName).toBe('数学-笔记-第一章.md');
    expect(sanitized.artifact.fileName).not.toMatch(/[:?*<>|"\\/]/);
    expect(sanitized.artifact.title).toBe('数学-笔记-第一章');

    const reserved = await service.save(SCOPE, {
      title: 'CON',
      kind: 'markdown',
      content: '保留设备名'
    });
    expect(reserved.artifact.fileName).toBe('artifact.md');
    // 清洗后的文件名必须真实落盘
    const files = await fs.readdir(artifactsDirFor(dataRoot, SCOPE));
    expect(files).toContain('数学-笔记-第一章.md');
  });

  it('拒绝超过 UTF-8 字节上限、空白或非字符串内容，且不落盘', async () => {
    const { dataRoot, service } = await setup();
    await expect(
      service.save(SCOPE, { title: '过大', kind: 'markdown', content: 'a'.repeat(MAX_ARTIFACT_FILE_BYTES + 1) })
    ).rejects.toThrow('产物文件内容过大');
    await expect(
      service.save(SCOPE, {
        title: '多字节过大',
        kind: 'markdown',
        content: '中'.repeat(Math.floor(MAX_ARTIFACT_FILE_BYTES / 3) + 1)
      })
    ).rejects.toThrow('产物文件内容过大');
    await expect(
      service.save(SCOPE, { title: '空', kind: 'markdown', content: '   ' })
    ).rejects.toThrow('产物内容不能为空');
    await expect(
      service.save(SCOPE, { title: '空', kind: 'markdown', content: '' })
    ).rejects.toThrow('产物内容不能为空');
    await expect(
      service.save(SCOPE, { title: '类型错', kind: 'markdown', content: 123 })
    ).rejects.toThrow();
    await expect(
      service.save(SCOPE, { title: 123, kind: 'markdown', content: '内容' })
    ).rejects.toThrow();
    await expect(service.save(SCOPE, null)).rejects.toThrow();
    expect(await pathExists(artifactsDirFor(dataRoot, SCOPE))).toBe(false);
  });

  it('服务端严格校验 SVG，拒绝实体编码协议、外链资源、危险样式与畸形事件属性，且不落盘', async () => {
    const { dataRoot, service } = await setup();
    const maliciousSvgs = [
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript&#58;alert(1)"><rect width="10" height="10"/></a></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><image href="https://evil.example/x.png"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/x.css");</style><rect width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><animate attributeName="href" to="javascript:alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect/onmouseover="alert(1)"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg" /onload="alert(1)"></svg>',
      '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg xmlns="http://www.w3.org/2000/svg">&xxe;</svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><div>劫持</div></foreignObject></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(https://evil.example/x)" width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:url(#grad)" width="10" height="10"/></svg>',
      '<svg xmlns="http://www.w3.org/2000/svg"><set attributeName="href" to="javascript:alert(1)"/></svg>'
    ];

    for (const [index, content] of maliciousSvgs.entries()) {
      await expect(
        service.save(SCOPE, { title: `恶意SVG-${index}`, kind: 'svg', content })
      ).rejects.toThrow();
    }
    expect(await pathExists(artifactsDirFor(dataRoot, SCOPE))).toBe(false);
  });

  it('接受安全的 SVG 渐变、片段引用、内嵌样式与 base64 位图', async () => {
    const { dataRoot, service } = await setup();
    const safeSvg = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">',
      '<defs><linearGradient id="g"><stop offset="0%" stop-color="#336699"/></linearGradient>',
      '<clipPath id="c"><rect width="50" height="50"/></clipPath></defs>',
      '<style>.safe { fill: url(#g); }</style>',
      '<g clip-path="url(#c)"><rect class="safe" fill="url(#g)" width="50" height="50"/></g>',
      '<image href="data:image/png;base64,iVBORw0KGgo=" width="4" height="4"/>',
      '</svg>'
    ].join('');
    const saved = await service.save(SCOPE, { title: '安全图示', kind: 'svg', content: safeSvg });
    expect(saved.artifact.fileName).toBe('安全图示.svg');
    expect((await service.read(SCOPE, saved.artifact.fileName)).content).toBe(safeSvg);
    expect((await fs.readdir(artifactsDirFor(dataRoot, SCOPE))).sort()).toEqual(['安全图示.svg']);
  });

  it('已落盘的危险 SVG 在读取、解析打开路径与导出时均被拒绝', async () => {
    const { dataRoot, service } = await setup();
    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    await fs.mkdir(artifactsDir, { recursive: true });
    const malicious =
      '<svg xmlns="http://www.w3.org/2000/svg"><a href="javascript&#58;alert(1)"><rect/></a></svg>';
    await fs.writeFile(path.join(artifactsDir, '危险.svg'), malicious, 'utf8');
    const destination = path.join(dataRoot, '危险导出.svg');

    await expect(service.read(SCOPE, '危险.svg')).rejects.toThrow(/SVG/);
    await expect(service.resolveExistingPath(SCOPE, '危险.svg')).rejects.toThrow(/SVG/);
    await expect(service.exportTo(SCOPE, '危险.svg', destination)).rejects.toThrow(/SVG/);
    expect(await pathExists(destination)).toBe(false);
  });

  it('并发保存同名产物时串行分配文件名且不互相覆盖', async () => {
    const { dataRoot, service } = await setup();
    const [first, second] = await Promise.all([
      service.save(SCOPE, { title: '并行笔记', kind: 'markdown', content: '甲内容' }),
      service.save(SCOPE, { title: '并行笔记', kind: 'markdown', content: '乙内容' })
    ]);
    const fileNames = [first.artifact.fileName, second.artifact.fileName].sort();
    expect(fileNames).toEqual(['并行笔记-2.md', '并行笔记.md']);
    expect(new Set(fileNames).size).toBe(2);
    const contents = await Promise.all([
      service.read(SCOPE, first.artifact.fileName),
      service.read(SCOPE, second.artifact.fileName)
    ]);
    expect(contents.map((item) => item.content).sort()).toEqual(['乙内容', '甲内容'].sort());
    expect((await fs.readdir(artifactsDirFor(dataRoot, SCOPE))).sort()).toEqual(fileNames);
  });

  it('拒绝超过标题上限的产物标题', async () => {
    const { service } = await setup();
    await expect(
      service.save(SCOPE, {
        title: '标'.repeat(MAX_ARTIFACT_TITLE_LENGTH + 1),
        kind: 'markdown',
        content: '内容'
      })
    ).rejects.toThrow(/标题/);
  });

  it('60 字符标题的同名重复保存仍能分配合法后缀文件名', async () => {
    const { service } = await setup();
    const title = '图'.repeat(60);
    const first = await service.save(SCOPE, { title, kind: 'markdown', content: '第一份' });
    const second = await service.save(SCOPE, { title, kind: 'markdown', content: '第二份' });
    expect(first.artifact.fileName).toBe(`${title}.md`);
    expect(second.artifact.fileName).not.toBe(first.artifact.fileName);
    expect(second.artifact.fileName.endsWith('.md')).toBe(true);
    expect([...second.artifact.fileName.replace(/\.md$/, '')].length).toBeLessThanOrEqual(60);
    expect((await service.read(SCOPE, first.artifact.fileName)).content).toBe('第一份');
    expect((await service.read(SCOPE, second.artifact.fileName)).content).toBe('第二份');
  });

  it('拒绝不支持的产物类型与不合法的绘图内容', async () => {
    const { service } = await setup();
    await expect(
      service.save(SCOPE, { title: '网页', kind: 'html', content: '<p>x</p>' })
    ).rejects.toThrow('产物类型无效');
    await expect(
      service.save(SCOPE, { title: '类型缺失', kind: undefined, content: 'x' })
    ).rejects.toThrow('产物类型无效');
    await expect(
      service.save(SCOPE, { title: '坏图', kind: 'svg', content: '<div>不是 SVG</div>' })
    ).rejects.toThrow();
    await expect(
      service.save(SCOPE, {
        title: '坏函数',
        kind: 'function',
        content: '{"expressions": "bad"}'
      })
    ).rejects.toThrow();
    await expect(
      service.save(SCOPE, { title: '坏几何', kind: 'geometry', content: 'not json' })
    ).rejects.toThrow();
    await expect(
      service.save(SCOPE, { title: '坏流程图', kind: 'mermaid', content: '   ' })
    ).rejects.toThrow();
  });

  it('拒绝非法文件名、路径穿越与跨工作区访问', async () => {
    const { dataRoot, service } = await setup();
    const saved = await service.save(SCOPE, { title: '正常', kind: 'markdown', content: '内容' });
    const badNames = [
      '../x.md',
      '..\\x.md',
      'sub/a.md',
      'a/../../b.md',
      'a.txt',
      '',
      ' bad.md',
      '.hidden.md',
      'a.md\0'
    ];
    for (const bad of badNames) {
      await expect(service.read(SCOPE, bad)).rejects.toThrow('产物文件名不合法');
      await expect(service.resolveExistingPath(SCOPE, bad)).rejects.toThrow('产物文件名不合法');
      await expect(service.exportTo(SCOPE, bad, path.join(dataRoot, 'out.md'))).rejects.toThrow(
        '产物文件名不合法'
      );
    }
    expect((await service.read(SCOPE, saved.artifact.fileName)).content).toBe('内容');

    // 另一工作区目录真实存在，但解析器拒绝时仍不能访问
    const otherScope: ChatScope = { mode: 'exam', workspaceId: 'ws-2' };
    await createWorkspace(dataRoot, otherScope, true);
    const restricted = new ArtifactService({
      dataRoot,
      resolveWorkspace: async (mode, workspaceId) => mode === 'exam' && workspaceId === 'ws-1'
    });
    await expect(restricted.list(otherScope)).rejects.toThrow('工作区不存在或已被删除');
    await expect(
      restricted.save(otherScope, { title: '越权', kind: 'markdown', content: '越权' })
    ).rejects.toThrow('工作区不存在或已被删除');
    await expect(
      restricted.read(otherScope, saved.artifact.fileName)
    ).rejects.toThrow('工作区不存在或已被删除');
    expect(await fs.readdir(artifactsDirFor(dataRoot, otherScope))).toEqual([]);

    await expect(
      service.read({ mode: 'explore' as never, workspaceId: 'ws-1' }, saved.artifact.fileName)
    ).rejects.toThrow();
    await expect(
      service.read({ mode: 'exam', workspaceId: '../ws-1' }, saved.artifact.fileName)
    ).rejects.toThrow();
    await expect(
      service.list({ mode: 'exam', workspaceId: 'ws-missing' })
    ).rejects.toThrow('工作区不存在或已被删除');
  });

  it('list 首次访问自动创建 artifacts 目录，并忽略临时文件、未知扩展名、目录与符号链接', async () => {
    const { dataRoot, service } = await setup();
    const empty = await service.list(SCOPE);
    expect(empty).toEqual({ artifacts: [] });
    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    expect((await fs.stat(artifactsDir)).isDirectory()).toBe(true);

    await fs.writeFile(path.join(artifactsDir, '有效.md'), '# 有效', 'utf8');
    await fs.writeFile(path.join(artifactsDir, '~$临时.md'), '# 临时', 'utf8');
    await fs.writeFile(path.join(artifactsDir, '未知.txt'), '文本', 'utf8');
    await fs.writeFile(path.join(artifactsDir, '无扩展名'), '文本', 'utf8');
    await fs.mkdir(path.join(artifactsDir, '子目录'));
    await fs.mkdir(path.join(artifactsDir, '子目录.md'));
    const outside = await tempDir();
    await fs.writeFile(path.join(outside, '外部内容.md'), '# 外部', 'utf8');
    await makeDirLink(outside, path.join(artifactsDir, '链接.md'));
    cleanups.push(() => removeDirLink(path.join(artifactsDir, '链接.md')));

    const snapshot = await service.list(SCOPE);
    expect(snapshot.artifacts.map((a) => a.fileName)).toEqual(['有效.md']);
  });

  it('list 按更新时间倒序、同时间按文件名升序排列', async () => {
    const { dataRoot, service } = await setup();
    await service.save(SCOPE, { title: 'b', kind: 'markdown', content: 'b' });
    await service.save(SCOPE, { title: 'a', kind: 'markdown', content: 'a' });
    await service.save(SCOPE, { title: 'c', kind: 'markdown', content: 'c' });
    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    const same = new Date('2026-01-01T00:00:00.000Z');
    const older = new Date('2025-12-31T00:00:00.000Z');
    const newer = new Date('2026-01-02T00:00:00.000Z');
    await fs.utimes(path.join(artifactsDir, 'a.md'), same, same);
    await fs.utimes(path.join(artifactsDir, 'b.md'), newer, newer);
    await fs.utimes(path.join(artifactsDir, 'c.md'), older, older);

    const snapshot = await service.list(SCOPE);
    expect(snapshot.artifacts.map((a) => a.fileName)).toEqual(['b.md', 'a.md', 'c.md']);
    expect(snapshot.artifacts[0]!.updatedAt).toBe(newer.toISOString());

    await fs.utimes(path.join(artifactsDir, 'b.md'), same, same);
    const tied = await service.list(SCOPE);
    expect(tied.artifacts.map((a) => a.fileName)).toEqual(['a.md', 'b.md', 'c.md']);
  });

  it('artifacts 目录被替换为 junction/符号链接时 list/save/read/export 全部拒绝且不触碰外部目录', async () => {
    const { dataRoot, service } = await setup();
    const outside = await tempDir();
    const outsideFile = path.join(outside, '外部.md');
    await fs.writeFile(outsideFile, '外部机密', 'utf8');
    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    await fs.rm(artifactsDir, { recursive: true, force: true });
    await makeDirLink(outside, artifactsDir);
    cleanups.push(() => removeDirLink(artifactsDir));

    const destination = path.join(outside, '导出.md');
    await expect(service.list(SCOPE)).rejects.toThrow(/符号链接|重解析点/);
    await expect(
      service.save(SCOPE, { title: '新产物', kind: 'markdown', content: '写入' })
    ).rejects.toThrow(/符号链接|重解析点/);
    await expect(service.read(SCOPE, '外部.md')).rejects.toThrow(/符号链接|重解析点|超出/);
    await expect(service.resolveExistingPath(SCOPE, '外部.md')).rejects.toThrow(
      /符号链接|重解析点|超出/
    );
    await expect(service.exportTo(SCOPE, '外部.md', destination)).rejects.toThrow(
      /符号链接|重解析点|超出/
    );

    expect((await fs.readdir(outside)).sort()).toEqual(['外部.md']);
    expect(await fs.readFile(outsideFile, 'utf8')).toBe('外部机密');
  });

  it('artifacts 内文件被替换为符号链接/junction 时 read/resolve/export 拒绝且外部文件不受影响', async () => {
    const { dataRoot, service } = await setup();
    const outside = await tempDir();
    const outsideFile = path.join(outside, '机密.md');
    await fs.writeFile(outsideFile, '外部机密内容', 'utf8');
    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    await fs.mkdir(artifactsDir, { recursive: true });
    const linkPath = path.join(artifactsDir, '外链.md');
    if (process.platform === 'win32') {
      // Windows 无权限创建文件符号链接时，用指向目录的 junction 同样触发重解析点防护。
      await makeDirLink(outside, linkPath);
    } else {
      await fs.symlink(outsideFile, linkPath, 'file');
    }
    cleanups.push(() => removeDirLink(linkPath));

    await expect(service.read(SCOPE, '外链.md')).rejects.toThrow(/符号链接|重解析点|超出/);
    await expect(service.resolveExistingPath(SCOPE, '外链.md')).rejects.toThrow(
      /符号链接|重解析点|超出/
    );
    const exported = path.join(outside, '导出.md');
    await expect(service.exportTo(SCOPE, '外链.md', exported)).rejects.toThrow(
      /符号链接|重解析点|超出/
    );
    expect(await fs.readFile(outsideFile, 'utf8')).toBe('外部机密内容');
    expect((await service.list(SCOPE)).artifacts).toEqual([]);
  });

  it('读取不存在的产物、目录冒充文件与超大产物时给出明确错误', async () => {
    const { dataRoot, service } = await setup();
    await expect(service.read(SCOPE, '不存在.md')).rejects.toThrow('产物文件不存在');
    await expect(service.resolveExistingPath(SCOPE, '不存在.md')).rejects.toThrow('产物文件不存在');
    await expect(
      service.exportTo(SCOPE, '不存在.md', path.join(dataRoot, 'out.md'))
    ).rejects.toThrow('产物文件不存在');

    const artifactsDir = artifactsDirFor(dataRoot, SCOPE);
    await fs.mkdir(artifactsDir, { recursive: true });
    await fs.mkdir(path.join(artifactsDir, '目录.md'));
    await expect(service.read(SCOPE, '目录.md')).rejects.toThrow('产物文件不存在');

    await fs.writeFile(
      path.join(artifactsDir, '超大.md'),
      Buffer.alloc(MAX_ARTIFACT_FILE_BYTES + 1, 0x61)
    );
    await expect(service.read(SCOPE, '超大.md')).rejects.toThrow(/过大/);
    await expect(
      service.exportTo(SCOPE, '超大.md', path.join(dataRoot, 'out.md'))
    ).rejects.toThrow(/过大/);
  });

  it('resolveExistingPath 返回工作区内产物的绝对路径', async () => {
    const { dataRoot, service } = await setup();
    const saved = await service.save(SCOPE, { title: '绝对', kind: 'markdown', content: '内容' });
    const resolved = await service.resolveExistingPath(SCOPE, saved.artifact.fileName);
    expect(path.isAbsolute(resolved)).toBe(true);
    expect(resolved).toBe(path.join(artifactsDirFor(dataRoot, SCOPE), saved.artifact.fileName));
    expect((await fs.realpath(resolved)).startsWith(await fs.realpath(workspaceDirFor(dataRoot, SCOPE)))).toBe(true);
  });

  it('exportTo 按原始字节复制到目标路径，并拒绝非法或不可写目标', async () => {
    const { dataRoot, service } = await setup();
    const sourceContent = '# 导出内容\r\n含中文与符号：α≤β\n';
    const saved = await service.save(SCOPE, {
      title: '导出笔记',
      kind: 'markdown',
      content: sourceContent
    });
    const destinationDir = await tempDir();
    const destination = path.join(destinationDir, '我的导出.md');
    await service.exportTo(SCOPE, saved.artifact.fileName, destination);
    expect(await fs.readFile(destination, 'utf8')).toBe(sourceContent);
    const sourceBytes = await fs.readFile(
      path.join(artifactsDirFor(dataRoot, SCOPE), saved.artifact.fileName)
    );
    expect(await fs.readFile(destination)).toEqual(sourceBytes);

    await expect(service.exportTo(SCOPE, saved.artifact.fileName, '')).rejects.toThrow('导出路径不合法');
    await expect(service.exportTo(SCOPE, saved.artifact.fileName, 'relative/out.md')).rejects.toThrow(
      '导出路径不合法'
    );
    await expect(service.exportTo(SCOPE, saved.artifact.fileName, 123 as never)).rejects.toThrow(
      '导出路径不合法'
    );
    await expect(
      service.exportTo(SCOPE, saved.artifact.fileName, destinationDir)
    ).rejects.toThrow('导出产物文件失败');
    // 源产物保持完好
    expect((await service.read(SCOPE, saved.artifact.fileName)).content).toBe(sourceContent);
  });
});
