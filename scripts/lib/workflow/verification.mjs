import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

function run(command, args, cwd, env) {
  const windows = process.platform === 'win32';
  const file = windows && command === 'pnpm' ? 'cmd.exe' : command;
  const argv = windows && command === 'pnpm'
    ? ['/d', '/c', 'pnpm', ...args]
    : args;
  const result = spawnSync(file, argv, {
    cwd,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw new Error(`Unable to run ${command}: ${result.error.message}`);
  return {
    code: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function git(repo, args, cwd = repo) {
  const result = run('git', ['-C', cwd, ...args], cwd, process.env);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.code}).\n${result.stderr || result.stdout}`);
  }
  return result.stdout.trim();
}

function checkRepo(repo) {
  if (!path.isAbsolute(repo)) throw new Error('repo must be an absolute path');
  const root = git(repo, ['rev-parse', '--show-toplevel']);
  if (path.resolve(root).toLowerCase() !== path.resolve(repo).toLowerCase()) {
    throw new Error(`repo must name the Git worktree root: ${root}`);
  }
}

function checkRevision(repo, revision, label) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{40,64}$/i.test(revision)) {
    throw new Error(`${label} must be a full Git object ID`);
  }
  const resolved = git(repo, ['rev-parse', '--verify', `${revision}^{commit}`]);
  if (resolved.toLowerCase() !== revision.toLowerCase()) {
    throw new Error(`${label} does not resolve to the supplied commit`);
  }
}

function validateExtra(extra) {
  if (!Array.isArray(extra)) throw new Error('extra must be an array of script paths');
  for (const script of extra) {
    if (typeof script !== 'string' ||
        !/^scripts\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.mjs$/.test(script)) {
      throw new Error(`Invalid extra verification path: ${script}`);
    }
  }
}

function verifyNode() {
  const result = run('node', ['--version'], process.cwd(), process.env);
  const match = result.stdout.trim().match(/^v(\d+)\./);
  if (result.code !== 0 || !match || Number(match[1]) < 22) {
    throw new Error(`Node.js 22 or newer is required for integration verification. ${result.stderr || result.stdout}`);
  }
}

async function runExtra(repo, worktree, extra, env, log) {
  for (const relative of extra) {
    const script = path.resolve(worktree, relative);
    const rel = path.relative(worktree, script);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      throw new Error(`Verification script escapes temporary worktree: ${relative}`);
    }
    const entry = git(repo, ['ls-files', '--stage', '--', relative], worktree);
    if (!/^(100644|100755) [0-9a-f]+ 0\t/.test(entry)) {
      throw new Error(`Additional verification must be a tracked regular script: ${relative}`);
    }
    let component = worktree;
    for (const segment of relative.split('/')) {
      component = path.join(component, segment);
      if ((await lstat(component)).isSymbolicLink()) {
        throw new Error(`Additional verification cannot traverse a link: ${relative}`);
      }
    }
    const result = run('node', [script], worktree, env);
    log.steps.push({ command: `node ${relative}`, code: result.code, stdout: result.stdout, stderr: result.stderr });
    if (result.code !== 0) throw new Error(`Additional verification failed: ${relative}`);
  }
}

function changedFiles(worktree, args) {
  const result = run('git', ['-C', worktree, ...args], worktree, process.env);
  if (result.code !== 0) throw new Error(`Unable to inspect verification changes: ${result.stderr}`);
  return result.stdout.split('\0').filter(Boolean).sort();
}

const contentHash = data => createHash('sha256').update(data).digest('hex');

async function captureBaseline(worktree) {
  const untracked = changedFiles(worktree, ['ls-files', '--others', '--exclude-standard', '-z']);
  const untrackedContents = [];
  for (const name of untracked) {
    const file = path.join(worktree, name);
    const stat = await lstat(file);
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      throw new Error(`Unexpected untracked file type: ${name}`);
    }
    untrackedContents.push([name, stat.mode, contentHash(
      stat.isSymbolicLink() ? await readlink(file) : await readFile(file),
    )]);
  }
  const diff = run('git', ['-C', worktree, 'diff', '--binary', '--full-index',
    '--no-ext-diff', '--no-textconv'], worktree, process.env);
  if (diff.code !== 0) throw new Error(`Cannot inspect tracked changes: ${diff.stderr}`);
  return {
    head: git(worktree, ['rev-parse', 'HEAD']),
    indexTree: git(worktree, ['write-tree']),
    workingDiffHash: contentHash(diff.stdout),
    untrackedContents,
  };
}

async function assertUnchanged(worktree, baseline) {
  const actual = await captureBaseline(worktree);
  for (const key of Object.keys(baseline)) {
    if (JSON.stringify(actual[key]) !== JSON.stringify(baseline[key])) {
      throw new Error(`Verification changed ${key}. Before: ${JSON.stringify(baseline[key])}. After: ${JSON.stringify(actual[key])}.`);
    }
  }
}

function cleanEnv() {
  return {
    ...process.env,
    CI: 'true',
    PNPM_CONFIG_CONFIRM_MODULES_PURGE: 'false',
    COREPACK_ENABLE_NETWORK: '0',
    npm_config_offline: 'true',
    ELECTRON_DISABLE_BINARY_DOWNLOAD: '1',
  };
}

async function installAndVerify(worktree, extra, skip, log) {
  verifyNode();
  const env = cleanEnv();
  const baseline = await captureBaseline(worktree);
  const install = run('pnpm', ['install', '--frozen-lockfile', '--package-import-method', 'copy'], worktree, env);
  log.steps.push({ command: 'pnpm install --frozen-lockfile --package-import-method copy', code: install.code, stdout: install.stdout, stderr: install.stderr });
  if (install.code !== 0) throw new Error('Frozen isolated dependency installation failed.');
  if (!skip) {
    const verification = run('pnpm', ['verify'], worktree, env);
    log.steps.push({ command: 'pnpm verify', code: verification.code, stdout: verification.stdout, stderr: verification.stderr });
    if (verification.code !== 0) throw new Error('pnpm verify failed on the final integration tree.');
  } else {
    log.steps.push({ command: 'pnpm verify', code: 'SKIPPED', reason: 'Explicitly approved skip flag' });
  }
  await runExtra(path.resolve(worktree), worktree, extra, env, log);
  await assertUnchanged(worktree, baseline);
}

function failureRecord(directory) {
  return path.join(directory, 'workflow-verification-failure.json');
}

async function persistFailure(recordPath, log, error) {
  log.error = error instanceof Error ? error.message : String(error);
  try {
    await writeFile(recordPath, JSON.stringify(log, null, 2), 'utf8');
    return recordPath;
  } catch (writeError) {
    return `${recordPath} (record write failed: ${writeError.message})`;
  }
}

async function persistAudit(repo, log, status) {
  const common = path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir']));
  if ((await lstat(common)).isSymbolicLink()) throw new Error('Refusing linked Git common directory');
  const dir = path.join(common, 'workflow-verification');
  await mkdir(dir, { recursive: true });
  if ((await lstat(dir)).isSymbolicLink()) throw new Error('Refusing linked audit directory');
  const record = path.join(dir, `${log.expectedTree ?? log.tree}-${randomUUID()}.json`);
  log.audit = record;
  log.status = status;
  log.node = process.version;
  await writeFile(record + '.tmp', JSON.stringify(log, null, 2), { flag: 'wx', mode: 0o600 });
  await rename(record + '.tmp', record);
}

async function removeSuccessfulWorktree(repo, worktree, directory) {
  const resolvedDirectory = path.resolve(directory);
  const resolvedWorktree = path.resolve(worktree);
  if (resolvedWorktree !== path.join(resolvedDirectory, 'tree') ||
      (await lstat(directory)).isSymbolicLink() ||
      (await lstat(worktree)).isSymbolicLink() ||
      path.dirname(await realpath(directory)) !== await realpath(tmpdir()) ||
      path.dirname(await realpath(worktree)) !== await realpath(directory) ||
      !path.basename(resolvedDirectory).startsWith('codex-workflow-verify-')) {
    throw new Error('Refusing to remove a worktree outside its dedicated temporary directory.');
  }
  // Discard only the temporary merge that we staged here after checking the
  // full tree and user-visible file deltas. Normal Git removal refuses dirty trees.
  const marker = git(worktree, ['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD']);
  const present = await lstat(marker).catch(err => {
    if (err.code !== 'ENOENT') throw err;
    return null;
  });
  if (present) git(worktree, ['merge', '--abort']);
  git(repo, ['-c', 'core.longpaths=true', 'worktree', 'remove', worktree]);
  await rm(directory, { recursive: true, force: false });
}

async function verifyCommit(repo, merge, tree, extra, skip = false) {
  checkRepo(repo);
  checkRevision(repo, merge, 'merge');
  if (git(repo, ['rev-list', '-1', '--parents', merge]).split(' ').length !== 3) {
    throw new Error('Follow-up requires the original two-parent merge commit');
  }
  const actualTree = git(repo, ['rev-parse', `${merge}^{tree}`]);
  if (actualTree !== tree) throw new Error(`Merge tree mismatch. Expected ${tree}, got ${actualTree}.`);
  validateExtra(extra);
  const directory = await mkdtemp(path.join(tmpdir(), 'codex-workflow-verify-'));
  const worktree = path.join(directory, 'tree');
  const logPath = failureRecord(directory);
  const log = { repo, merge, tree, extra, startedAt: new Date().toISOString(), steps: [] };
  try {
    const add = run('git', ['-C', repo, 'worktree', 'add', '--detach', worktree, merge], repo, process.env);
    log.steps.push({ command: `git worktree add --detach ${merge}`, code: add.code, stdout: add.stdout, stderr: add.stderr });
    if (add.code !== 0) throw new Error('Unable to create a dedicated verification worktree.');
    const worktreeTree = git(repo, ['rev-parse', 'HEAD^{tree}'], worktree);
    if (worktreeTree !== tree) throw new Error(`Temporary worktree tree mismatch. Expected ${tree}, got ${worktreeTree}.`);
    await installAndVerify(worktree, extra, skip, log);
    log.finishedAt = new Date().toISOString();
    await persistAudit(repo, log, 'PASS');
    await removeSuccessfulWorktree(repo, worktree, directory);
    return { merge, tree, status: skip ? 'PENDING' : 'PASS', audit: log.audit, log };
  } catch (error) {
    const record = await persistFailure(logPath, log, error);
    throw new Error(`Final integration verification failed. Temporary worktree and diagnostic record retained at ${record}. ${log.error}`);
  }
}

async function verifyIntegration(repo, m, h, tree, extra, skip) {
  checkRepo(repo);
  checkRevision(repo, m, 'merge base');
  checkRevision(repo, h, 'reviewed head');
  if (m === h) throw new Error('Integration commits must be distinct.');
  if (typeof tree !== 'string' || !/^[0-9a-f]{40,64}$/i.test(tree)) {
    throw new Error('tree must be the full expected Git tree ID');
  }
  validateExtra(extra);
  const directory = await mkdtemp(path.join(tmpdir(), 'codex-workflow-verify-'));
  const worktree = path.join(directory, 'tree');
  const logPath = failureRecord(directory);
  const log = { repo, mergeBase: m, reviewedHead: h, expectedTree: tree, extra, skipVerify: skip, startedAt: new Date().toISOString(), steps: [] };
  try {
    const add = run('git', ['-C', repo, 'worktree', 'add', '--detach', worktree, m], repo, process.env);
    log.steps.push({ command: `git worktree add --detach ${m}`, code: add.code, stdout: add.stdout, stderr: add.stderr });
    if (add.code !== 0) throw new Error('Unable to create a dedicated integration worktree.');
    const merge = run('git', ['-C', worktree, 'merge', '--no-ff', '--no-commit', h], worktree, process.env);
    log.steps.push({ command: `git merge --no-ff --no-commit ${h}`, code: merge.code, stdout: merge.stdout, stderr: merge.stderr });
    if (merge.code !== 0) throw new Error('Reviewed head could not be merged into the current master baseline.');
    const actualTree = git(repo, ['write-tree'], worktree);
    if (actualTree !== tree) throw new Error(`Integration tree mismatch. Expected ${tree}, got ${actualTree}.`);
    await installAndVerify(worktree, extra, skip, log);
    log.finishedAt = new Date().toISOString();
    await persistAudit(repo, log, skip ? 'PENDING' : 'PASS');
    await removeSuccessfulWorktree(repo, worktree, directory);
    return { mergeBase: m, head: h, tree, status: skip ? 'PENDING' : 'PASS', audit: log.audit, log };
  } catch (error) {
    const record = await persistFailure(logPath, log, error);
    throw new Error(`Final integration verification failed. Temporary worktree and diagnostic record retained at ${record}. ${log.error}`);
  }
}

/** Verify the exact detached integration merge tree before the caller updates master. */
export function verify(repo, m, h, tree, extra, skip = false) {
  return verifyIntegration(repo, m, h, tree, extra, skip);
}

/** Run the same checks against an already-created merge commit for an approved follow-up. */
export async function reverify(repo, merge, tree, extra) {
  return verifyCommit(repo, merge, tree, extra);
}
