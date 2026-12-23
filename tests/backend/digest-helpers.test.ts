import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DigestCancelledError,
  DigestResourceLimitError,
  DigestTimeoutError,
  cancellationReason,
  isDigestCancellationError,
  isDigestResourceLimitError,
  normalizeAbortError,
  throwIfAborted
} from '../../src/main/backend/digest/errors';
import {
  escapeMarkdownTableCell,
  renderMarkdownTable
} from '../../src/main/backend/digest/table';
import { SafeStoreFs } from '../../src/main/backend/safe-fs';
import { createTempDir, removeTempDir } from '../helpers/temp-dir';

const dirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await createTempDir('study-workbench-digest-helpers-');
  dirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()!;
    await removeTempDir(dir).catch(() => undefined);
  }
});

describe('消化共享错误类型', () => {
  it('取消/超时/资源限制错误携带明确类型与可读消息', () => {
    const cancelled = new DigestCancelledError();
    expect(cancelled.name).toBe('DigestCancelledError');
    expect(cancelled.code).toBe('DIGEST_CANCELLED');
    expect(cancelled.message).toBe('消化已取消');
    expect(isDigestCancellationError(cancelled)).toBe(true);
    expect(isDigestCancellationError(new Error('消化已取消'))).toBe(false);

    const timeout = new DigestTimeoutError(1500);
    expect(timeout.name).toBe('DigestTimeoutError');
    expect(timeout.timeoutMs).toBe(1500);
    expect(timeout.message).toBe('消化超时（超过 1500 毫秒）');

    const limit = new DigestResourceLimitError('消化资源超限：测试');
    expect(limit.name).toBe('DigestResourceLimitError');
    expect(isDigestResourceLimitError(limit)).toBe(true);
  });

  it('从真实 AbortController 读取取消原因并归一 AbortError', () => {
    const controller = new AbortController();
    expect(() => throwIfAborted(controller.signal)).not.toThrow();
    controller.abort();
    expect(() => throwIfAborted(controller.signal)).toThrow(DigestCancelledError);
    expect(cancellationReason(controller.signal)).toBeInstanceOf(DigestCancelledError);

    const timeoutController = new AbortController();
    const timeout = new DigestTimeoutError(50);
    timeoutController.abort(timeout);
    expect(cancellationReason(timeoutController.signal)).toBe(timeout);
    expect(throwIfAborted).toBeTypeOf('function');
    expect(() => throwIfAborted(timeoutController.signal)).toThrow(timeout);

    const abortError = Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    expect(normalizeAbortError(abortError, undefined)).toBeInstanceOf(DigestCancelledError);
    expect(normalizeAbortError(new Error('其他失败'), controller.signal)).toBeInstanceOf(
      DigestCancelledError
    );
    expect(normalizeAbortError(new Error('其他失败'), undefined)).toMatchObject({
      message: '其他失败'
    });
  });
});

describe('共享 Markdown 表格 helper', () => {
  it('转义管道、反斜杠与换行，渲染 GFM 表格并补齐列数', () => {
    expect(escapeMarkdownTableCell(' a|b\\c \n d ')).toBe('a\\|b\\\\c d');
    const table = renderMarkdownTable([
      ['标题', '值'],
      ['甲|乙', '第一行\n第二行'],
      ['只有一列']
    ]);
    expect(table).toBe(
      [
        '| 标题 | 值 |',
        '| --- | --- |',
        '| 甲\\|乙 | 第一行 第二行 |',
        '| 只有一列 |  |'
      ].join('\n')
    );
  });

  it('空输入返回空字符串，单行数据也输出合法 GFM 表格', () => {
    expect(renderMarkdownTable([])).toBe('');
    expect(renderMarkdownTable([['', '  ']])).toBe('');
    expect(renderMarkdownTable([['单行']])).toBe(['| 单行 |', '| --- |'].join('\n'));
    expect(renderMarkdownTable([['  列一  ', '列二']])).toBe(
      ['| 列一 | 列二 |', '| --- | --- |'].join('\n')
    );
  });
});

describe('SafeStoreFs 安全读取入口', () => {
  it('在根目录内读取原始字节并支持大小上限与错误文案', async () => {
    const root = await tempDir();
    const safeFs = new SafeStoreFs(root);
    await safeFs.ensureRootSafe();
    const content = new Uint8Array([0, 1, 2, 255]);
    await fs.writeFile(path.join(root, '资料.bin'), content);

    const bytes = await safeFs.readFileBytes(['资料.bin']);
    expect(Array.from(bytes)).toEqual([0, 1, 2, 255]);

    await expect(
      safeFs.readFileBytes(['资料.bin'], { maxBytes: 3, tooLargeError: '超出读取上限' })
    ).rejects.toThrow('超出读取上限');
    await expect(
      safeFs.readFileBytes(['不存在.txt'], { missingError: '源文件不存在' })
    ).rejects.toThrow('源文件不存在');
    await expect(safeFs.readFileBytes(['../越界.txt'])).rejects.toThrow(/超出当前工作区资料库范围/);
  });

  it('真实已取消 signal 会中止读取', async () => {
    const root = await tempDir();
    const safeFs = new SafeStoreFs(root);
    await safeFs.ensureRootSafe();
    await fs.writeFile(path.join(root, '笔记.txt'), '内容', 'utf8');
    const controller = new AbortController();
    controller.abort();
    await expect(
      safeFs.readFileBytes(['笔记.txt'], { signal: controller.signal })
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('拒绝通过目录联接（符号链接/重解析点）读取根目录外文件', async () => {
    const root = await tempDir();
    const outside = await tempDir();
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret', 'utf8');
    const safeFs = new SafeStoreFs(root);
    await safeFs.ensureRootSafe();
    let linked = false;
    try {
      await fs.symlink(outside, path.join(root, 'link'), 'junction');
      linked = true;
    } catch {
      linked = false;
    }
    if (!linked) return;
    await expect(safeFs.readFileBytes(['link', 'secret.txt'])).rejects.toThrow(/符号链接|重解析点/);
  });
});
