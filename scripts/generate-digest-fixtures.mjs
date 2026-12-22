#!/usr/bin/env node
// Ticket 13 本地消化测试夹具生成器（Node 22+，确定性输出）。
//
// 用法：
//   node scripts/generate-digest-fixtures.mjs            生成并自检 tests/fixtures/digest/
//   node scripts/generate-digest-fixtures.mjs --check    仅校验现有夹具与确定性输出一致且结构合法
//   node scripts/generate-digest-fixtures.mjs --out-dir <dir>  生成到指定目录
//
// 所有文件都不含随机数、当前时间或环境相关内容：PDF 使用固定对象顺序与 FlateDecode(level 9)，
// PPTX 使用 fflate 固定 ZIP 条目顺序、固定 DOS 时间（1980-01-01 00:00:00）与 level 9；
// XML 结构使用 fast-xml-parser 的 XMLValidator / preserveOrder 解析器校验（含 OMML 标签结构）。

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildAllFixtures, sha256 } from './lib/digest-fixtures/index.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT_DIR = path.resolve(SCRIPT_DIR, '..', 'tests', 'fixtures', 'digest');

function parseCliArgs(argv) {
  let checkOnly = false;
  let outDir = DEFAULT_OUT_DIR;
  let help = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') checkOnly = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--out-dir') {
      const value = argv[index + 1];
      if (!value) throw new Error('--out-dir 缺少目录参数');
      outDir = path.resolve(process.cwd(), value);
      index += 1;
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return { checkOnly, outDir, help };
}

function formatHelp() {
  return [
    'Ticket 13 本地消化夹具生成器（Node 22+，确定性输出）',
    '',
    '用法：',
    '  node scripts/generate-digest-fixtures.mjs [选项]',
    '',
    '选项：',
    '  --check             仅校验现有夹具（字节与确定性生成结果一致且结构合法），不写文件',
    '  --out-dir <dir>     输出目录（默认 tests/fixtures/digest）',
    '  --help, -h          显示本帮助',
    '',
    '生成文件：',
    '  sample-notes.txt       标题、tab 表格、公式、嵌套列表',
    '  sample-notes.md        多级标题、表格、$...$/$$...$$ 公式、图片位置',
    '  sample-text.pdf        PDF 1.4，3 页，FlateDecode 内容流：标题段落 / 表格 / 公式+2x2 RGB 图片',
    '  sample-slides.pptx     3 页幻灯片：标题+多级列表 / 表格 / 结构化 OMML（m:sSup E = mc^2 + m:f \\frac{a}{b}）+ p:pic→1x1 PNG',
    '  scan-no-text.pdf       仅图片无文字层的扫描件 PDF（失败状态验证）',
    '  sample-malicious.md    带恶意 HTML/脚本/远程资源的 Markdown（安全渲染验证）'
  ].join('\n');
}

async function main() {
  let options;
  try {
    options = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`参数错误：${error.message}\n\n${formatHelp()}\n`);
    process.exitCode = 2;
    return;
  }
  if (options.help) {
    process.stdout.write(`${formatHelp()}\n`);
    return;
  }

  const fixtures = buildAllFixtures();
  const outDir = options.outDir;
  if (!options.checkOnly) {
    await mkdir(outDir, { recursive: true });
  }

  const manifest = [];
  try {
    for (const fixture of fixtures) {
      const label = fixture.name;
      const validation = fixture.validate(fixture.data, label);
      const targetPath = path.join(outDir, fixture.name);
      if (options.checkOnly) {
        let existing;
        try {
          existing = await readFile(targetPath);
        } catch (error) {
          throw new Error(`缺少夹具 ${targetPath}：${error.message}（请先运行 node scripts/generate-digest-fixtures.mjs）`);
        }
        if (!existing.equals(fixture.data)) {
          throw new Error(
            `夹具 ${targetPath} 与确定性生成结果不一致（现有 ${existing.length} 字节 / 期望 ${fixture.data.length} 字节）；请重新运行生成器`
          );
        }
      } else {
        await writeFile(targetPath, fixture.data);
      }
      const digest = sha256(fixture.data);
      manifest.push({
        name: fixture.name,
        bytes: fixture.data.length,
        sha256: digest,
        summary: validation.summary
      });
      process.stdout.write(
        `${options.checkOnly ? '[check]' : '[write]'} ${fixture.name.padEnd(22)} ${String(fixture.data.length).padStart(6)} B  sha256=${digest.slice(0, 16)}…\n        ${validation.summary}\n`
      );
    }
  } catch (error) {
    process.stderr.write(`[失败] ${error.message}\n`);
    process.exitCode = 1;
    return;
  }

  process.stdout.write(
    `\n[ok] ${manifest.length} 个夹具${options.checkOnly ? '校验通过（确定性输出一致、结构合法）' : '已生成并自检通过'}：${outDir}\n`
  );
  process.stdout.write(`MANIFEST ${JSON.stringify(manifest)}\n`);
}

await main();
