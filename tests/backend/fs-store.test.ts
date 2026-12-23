import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SerialQueue,
  cleanupTempFiles,
  createTempFilePath,
  isTempFileName,
  readBytesFileIfExists,
  readJsonFile,
  readTextFileIfExists,
  writeJsonAtomic,
  writeTextAtomic,
  writeTextIfMissing,
  writeUniqueBackup
} from '../../src/main/backend/fs-store';
import { createTempDir, pathExists, removeTempDir } from '../helpers/temp-dir';

describe('共享 fs-store 内核', () => {
  let root: string;

  beforeEach(async () => {
    root = await createTempDir();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await removeTempDir(root);
  });

  it('原子写失败时保留原文件并清理同目录临时文件', async () => {
    const target = path.join(root, 'data.json');
    await fs.writeFile(target, '{"old":true}\n', 'utf8');
    const writtenPaths: string[] = [];
    const originalWriteFile = fs.writeFile.bind(fs);
    const writeSpy = vi.spyOn(fs, 'writeFile');
    writeSpy.mockImplementation(async (file, ...rest) => {
      writtenPaths.push(String(file));
      return originalWriteFile(file, ...rest);
    });

    const renameSpy = vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('rename boom'));
    await expect(writeJsonAtomic(target, { next: true })).rejects.toThrow('rename boom');

    expect(renameSpy).toHaveBeenCalledTimes(1);
    const tempPath = writtenPaths.find((item) => item !== target);
    expect(tempPath).toBeDefined();
    expect(path.dirname(tempPath!)).toBe(root);
    expect(tempPath!.endsWith('.tmp')).toBe(true);
    expect(await pathExists(tempPath!)).toBe(false);
    expect(await fs.readFile(target, 'utf8')).toBe('{"old":true}\n');

    const names = await fs.readdir(root);
    expect(names.filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('原子写临时文件写入失败时保留原文件且不遗留临时文件', async () => {
    const target = path.join(root, 'data.json');
    await fs.writeFile(target, '{"old":true}\n', 'utf8');
    const originalWriteFile = fs.writeFile.bind(fs);
    const writeSpy = vi.spyOn(fs, 'writeFile');
    writeSpy.mockImplementationOnce(async () => {
      throw new Error('write boom');
    });
    writeSpy.mockImplementation(originalWriteFile);

    await expect(writeJsonAtomic(target, { next: true })).rejects.toThrow('write boom');
    expect(await fs.readFile(target, 'utf8')).toBe('{"old":true}\n');
    expect(await fs.readdir(root)).toEqual(['data.json']);
  });

  it('写入前钩子失败时不创建临时文件或改动目标文件', async () => {
    const target = path.join(root, 'data.txt');
    await fs.writeFile(target, 'old', 'utf8');

    await expect(
      writeTextAtomic(target, 'new', {
        beforeWrite: () => {
          throw new Error('hook boom');
        }
      })
    ).rejects.toThrow('hook boom');

    expect(await fs.readFile(target, 'utf8')).toBe('old');
    expect(await fs.readdir(root)).toEqual(['data.txt']);
  });

  it('原子写成功后目标内容是完整新值且不留下临时文件', async () => {
    const target = path.join(root, 'nested', 'data.json');
    await writeJsonAtomic(target, { ok: 1 });
    expect(await fs.readFile(target, 'utf8')).toBe('{\n  "ok": 1\n}\n');
    expect(await fs.readdir(path.dirname(target))).toEqual(['data.json']);
  });

  it('临时文件名带固定 .tmp 后缀并位于目标同目录', () => {
    const target = path.join(root, 'abc.json');
    const tempPath = createTempFilePath(target);
    expect(path.dirname(tempPath)).toBe(root);
    expect(path.basename(tempPath).startsWith('abc.json.')).toBe(true);
    expect(isTempFileName(path.basename(tempPath))).toBe(true);
    expect(isTempFileName('ABC.TMP')).toBe(true);
    expect(isTempFileName('abc.json')).toBe(false);
  });

  it('损坏备份轮转：base-first 从原时间戳名开始，已存在时递增唯一后缀', async () => {
    const source = path.join(root, 'todos.json');
    const base = `${source}.bak-2026-12-22T09-00-00`;
    await fs.writeFile(source, 'raw-source', 'utf8');
    await fs.writeFile(base, 'existing-1', 'utf8');
    await fs.writeFile(`${base}-1`, 'existing-2', 'utf8');

    const backupPath = await writeUniqueBackup({
      basePath: base,
      data: Buffer.from('raw-backup'),
      startIndex: 0,
      maxAttempts: 10,
      conflictError: 'conflict'
    });

    expect(backupPath).toBe(`${base}-2`);
    expect(await fs.readFile(`${base}-2`, 'utf8')).toBe('raw-backup');
    expect(await fs.readFile(base, 'utf8')).toBe('existing-1');
    expect(await fs.readFile(`${base}-1`, 'utf8')).toBe('existing-2');
    expect(await fs.readFile(source, 'utf8')).toBe('raw-source');
  });

  it('损坏备份轮转：indexed-first 从 -1 开始且支持按源文件互斥复制及逐次钩子', async () => {
    const source = path.join(root, 'timer.json');
    const base = `${source}.bak-20261222-010203`;
    await fs.writeFile(source, 'raw-source', 'utf8');
    await fs.writeFile(`${base}-1`, 'existing-1', 'utf8');
    const attempts: string[] = [];

    const backupPath = await writeUniqueBackup({
      basePath: base,
      sourcePath: source,
      startIndex: 1,
      maxAttempts: 10,
      conflictError: 'conflict',
      beforeAttempt: (_sourcePath, targetPath) => {
        attempts.push(targetPath);
      }
    });

    expect(backupPath).toBe(`${base}-2`);
    expect(attempts).toEqual([`${base}-1`, `${base}-2`]);
    expect(await fs.readFile(`${base}-2`, 'utf8')).toBe('raw-source');
    expect(await fs.readFile(`${base}-1`, 'utf8')).toBe('existing-1');
    expect(await fs.readFile(source, 'utf8')).toBe('raw-source');
  });

  it('损坏备份轮转：尝试耗尽时抛出调用方指定的冲突错误且不覆盖已有备份', async () => {
    const base = path.join(root, 'data.json.bak-stamp');
    await fs.writeFile(base, 'existing', 'utf8');

    await expect(
      writeUniqueBackup({
        basePath: base,
        data: 'next',
        startIndex: 0,
        maxAttempts: 1,
        conflictError: '无法生成唯一的备份文件'
      })
    ).rejects.toThrow('无法生成唯一的备份文件');
    expect(await fs.readFile(base, 'utf8')).toBe('existing');
  });

  it('读取容错：缺失返回 missing，语法损坏返回 invalid，权限/占用错误必须抛出', async () => {
    expect(await readJsonFile(path.join(root, 'missing.json'))).toEqual({ status: 'missing' });
    const bad = path.join(root, 'bad.json');
    await fs.writeFile(bad, '{bad', 'utf8');
    expect(await readJsonFile(bad)).toEqual({ status: 'invalid' });
    const ok = path.join(root, 'ok.json');
    await fs.writeFile(ok, '{"a":1}', 'utf8');
    expect(await readJsonFile(ok)).toEqual({ status: 'ok', value: { a: 1 } });

    const eacces = Object.assign(new Error('denied'), { code: 'EACCES' });
    const spy = vi.spyOn(fs, 'readFile').mockRejectedValueOnce(eacces);
    await expect(readJsonFile(ok)).rejects.toMatchObject({ code: 'EACCES' });
    spy.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    await expect(readTextFileIfExists(ok)).rejects.toMatchObject({ code: 'EBUSY' });
  });

  it('按存在性读取文本/字节：ENOENT 返回 undefined，权限/占用错误不吞', async () => {
    expect(await readTextFileIfExists(path.join(root, 'none.txt'))).toBeUndefined();
    expect(await readBytesFileIfExists(path.join(root, 'none.bin'))).toBeUndefined();
    const file = path.join(root, 'text.txt');
    await fs.writeFile(file, 'hello', 'utf8');
    expect(await readTextFileIfExists(file)).toBe('hello');
    expect(await readBytesFileIfExists(file)).toEqual(Buffer.from('hello'));

    const readSpy = vi.spyOn(fs, 'readFile');
    readSpy.mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }));
    await expect(readBytesFileIfExists(file)).rejects.toMatchObject({ code: 'EACCES' });
    readSpy.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }));
    await expect(readBytesFileIfExists(file)).rejects.toMatchObject({ code: 'EBUSY' });
  });

  it('串行队列严格按顺序执行，前一个失败不阻塞后续任务，drain 等待全部完成', async () => {
    const queue = new SerialQueue();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = queue.enqueue(async () => {
      events.push('first:start');
      await firstGate;
      events.push('first:end');
      throw new Error('first boom');
    });
    const second = queue.enqueue(async () => {
      events.push('second:start');
      events.push('second:end');
      return 42;
    });

    await Promise.resolve();
    expect(events).toEqual(['first:start']);
    releaseFirst();
    await expect(first).rejects.toThrow('first boom');
    await expect(second).resolves.toBe(42);
    expect(events).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
    await expect(queue.drain()).resolves.toBeUndefined();
  });

  it('崩溃残留临时文件清理只处理 .tmp，并支持跳过目录/符号链接与错误回调', async () => {
    await fs.writeFile(path.join(root, 'a.json.1.tmp'), 'stale', 'utf8');
    await fs.writeFile(path.join(root, 'B.TMP'), 'stale', 'utf8');
    await fs.writeFile(path.join(root, 'keep.json'), 'keep', 'utf8');
    await fs.mkdir(path.join(root, 'dir.tmp'));
    const skipped: string[] = [];
    const errors: string[] = [];

    await cleanupTempFiles(root, {
      shouldRemove: async (name, target) => {
        const stat = await fs.lstat(target);
        if (stat.isDirectory()) {
          skipped.push(name);
          return false;
        }
        return true;
      },
      remove: async (target, name) => {
        if (name === 'B.TMP') throw new Error('locked');
        await fs.rm(target, { force: true });
      },
      onError: (name, error) => {
        errors.push(`${name}:${(error as Error).message}`);
      }
    });

    expect(await pathExists(path.join(root, 'a.json.1.tmp'))).toBe(false);
    expect(await pathExists(path.join(root, 'B.TMP'))).toBe(true);
    expect(await pathExists(path.join(root, 'keep.json'))).toBe(true);
    expect(await pathExists(path.join(root, 'dir.tmp'))).toBe(true);
    expect(skipped).toEqual(['dir.tmp']);
    expect(errors).toEqual(['B.TMP:locked']);
  });

  it('writeTextIfMissing 只在不存在时写入', async () => {
    const target = path.join(root, 'nested', 'init.txt');
    await writeTextIfMissing(target, 'first');
    await writeTextIfMissing(target, 'second');
    expect(await fs.readFile(target, 'utf8')).toBe('first');
  });
});
