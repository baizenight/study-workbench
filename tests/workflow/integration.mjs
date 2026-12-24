import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {fixture, git, run} from './fixture.mjs'

const failures = []
function check(name, action) {
  try { action(); console.log('PASS', name) }
  catch (error) { failures.push(`${name}: ${error.message}`); console.error('FAIL', name, error.message) }
}
function prepared() {
  const f = fixture()
  const {repo, dir, issue, g} = f
  const evidence = join(repo, 'evidence.txt')
  writeFileSync(evidence, 'Spec PASS\nStandards PASS\n')
  writeFileSync(issue, f.body().replace('ready-for-agent', 'in-review'))
  writeFileSync(join(repo, '.scratch/v1-foundation/issues/99-other.md'),
    '**Status:** ready-for-agent\n\n## Comments\n')
  g('add', '.')
  g('commit', '-m', 'docs: submit fixture ticket')
  const branch = 'ticket/03a-example'
  g('worktree', 'add', '-b', branch, dir, 'master')
  writeFileSync(join(dir, 'feature.txt'), 'feature\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '--no-verify', '-m', 'feat: fixture implementation (ticket 03a)')
  const head = git(dir, 'rev-parse', 'HEAD')
  const base = g('rev-parse', 'master')
  const approve = (...extra) => f.wf('approve', '03a', '-ReviewedHead', head,
    '-ReviewedBase', base, '-Reviewer', 'fixture-reviewer', '-Evidence', evidence, ...extra)
  return {...f, branch, head, base, approve, evidence}
}
function addMasterCommit(f, file, content, message = 'docs: PM record') {
  const target = join(f.repo, file)
  mkdirSync(join(target, '..'), {recursive: true})
  writeFileSync(target, content)
  f.g('add', file)
  f.g('commit', '--no-verify', '-m', message)
}
function expectWorkflowFail(f, args, pattern) {
  const result = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
    '-File', 'scripts/ticket-worktree.ps1', ...args], {cwd: f.repo, encoding: 'utf8', windowsHide: true})
  assert.equal(result.error, undefined, result.error?.message)
  assert.notEqual(result.status, 0, 'expected the workflow action to fail')
  assert.match(`${result.stdout}\n${result.stderr}`, pattern)
}

check('approval records bind reviewed HEAD, base, reviewer, evidence and normalized spec hash', () => {
  const f = prepared()
  f.approve()
  const comments = f.body()
  const match = comments.match(/^<!-- workflow-approval: (\{.*\}) -->$/m)
  assert.ok(match, 'missing machine-readable approval line')
  const approval = JSON.parse(match[1])
  assert.equal(approval.ReviewedHead, f.head)
  assert.equal(approval.ReviewedBase, f.base)
  assert.equal(approval.Reviewer, 'fixture-reviewer')
  assert.equal(approval.Evidence, f.evidence)
  assert.match(approval.SpecHash, /^[0-9a-f]{64}$/)
  assert.match(comments, /\*\*Status:\*\* ready-to-merge/)
})

check('PM documentation-only master record can pass integration preflight', () => {
  const f = prepared()
  f.approve()
  addMasterCommit(f, '.scratch/v1-foundation/issues/99-other.md',
    '**Status:** in-progress\n\n## Comments\nPM update\n', 'docs: PM record')
  assert.match(f.wf('finish', '03a', '-DryRun'), /Final-tree=/)
})

check('master source change after approval blocks the reviewed snapshot', () => {
  const f = prepared()
  f.approve()
  addMasterCommit(f, 'src/shared/change.ts', 'export const changed = true\n', 'feat: unrelated source')
  expectWorkflowFail(f, ['finish', '03a', '-DryRun'], /Master changed|revalidate|验证/i)
  assert.equal(f.g('status', '--porcelain'), '')
})

check('dirty master is rejected without changing refs or tracked content', () => {
  const f = prepared()
  f.approve()
  const before = f.g('rev-parse', 'master')
  writeFileSync(join(f.repo, 'dirty.txt'), 'keep\n')
  expectWorkflowFail(f, ['finish', '03a', '-DryRun'], /Uncommitted|dirty|未提交/i)
  assert.equal(f.g('rev-parse', 'master'), before)
  assert.equal(readFileSync(join(f.repo, 'dirty.txt'), 'utf8'), 'keep\n')
})

check('Git merge conflict is surfaced by dry-run and leaves master untouched', () => {
  const f = prepared()
  mkdirSync(join(f.dir, 'docs'), {recursive: true})
  writeFileSync(join(f.dir, 'docs/pm-log.md'), 'ticket side\n')
  git(f.dir, 'add', '.')
  git(f.dir, 'commit', '--no-verify', '-m', 'fix: conflict fixture')
  const moved = git(f.dir, 'rev-parse', 'HEAD')
  f.wf('approve', '03a', '-ReviewedHead', moved, '-ReviewedBase', f.base,
    '-Reviewer', 'fixture-reviewer', '-Evidence', f.evidence)
  addMasterCommit(f, 'docs/pm-log.md', 'master side\n')
  const before = f.g('rev-parse', 'master')
  const base = f.g('rev-parse', 'master')
  const command = `$ErrorActionPreference='Stop'; $repo=$pwd.Path; . ./scripts/lib/workflow/integration.ps1; Get-WorkflowMergeTree '${base}' '${moved}'`
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', command],
    {cwd: f.repo, encoding: 'utf8', windowsHide: true})
  assert.notEqual(r.status, 0)
  assert.match(`${r.stdout}\n${r.stderr}`, /Merge conflict|conflict/i)
  assert.equal(f.g('rev-parse', 'master'), before)
  assert.notEqual(moved, f.head)
})

check('moving the reviewed branch after approval invalidates SHA binding', () => {
  const f = prepared()
  f.approve()
  writeFileSync(join(f.dir, 'late.txt'), 'late commit\n')
  git(f.dir, 'add', '.')
  git(f.dir, 'commit', '--no-verify', '-m', 'fix: commit after review')
  const before = f.g('rev-parse', 'master')
  expectWorkflowFail(f, ['finish', '03a', '-DryRun'], /Reviewed HEAD changed|review|Reviewed-HEAD/i)
  assert.equal(f.g('rev-parse', 'master'), before)
})

check('changing ticket acceptance text invalidates the approval spec hash', () => {
  const f = prepared()
  f.approve()
  writeFileSync(f.issue, f.body().replace('- [ ] Test', '- [ ] Changed acceptance'))
  f.g('add', f.issue)
  f.g('commit', '-m', 'docs: change acceptance after review')
  expectWorkflowFail(f, ['finish', '03a', '-DryRun'], /scope changed|spec hash|review/i)
})

check('SkipVerify without all exception fields is rejected before any merge', () => {
  const f = prepared()
  f.approve()
  const before = f.g('rev-parse', 'master')
  expectWorkflowFail(f, ['finish', '03a', '-SkipVerify', '-DryRun'], /SkipVerify requires/i)
  assert.equal(f.g('rev-parse', 'master'), before)
})

check('post-merge recovery only closes the ticket and does not merge twice', () => {
  const f = prepared()
  f.approve()
  git(f.repo, 'merge', '--no-ff', '--no-edit', f.branch)
  const merge = f.g('rev-parse', 'HEAD')
  const tree = f.g('rev-parse', 'HEAD^{tree}')
  const journalDir = join(f.repo, '.git/workflow-recovery')
  mkdirSync(journalDir, {recursive: true})
  const parent = f.g('rev-parse', 'HEAD^1')
  assert.equal(f.g('rev-parse', 'HEAD^2'), f.head)
  writeFileSync(join(journalDir, '03a.json'), JSON.stringify({
    Version: 1, Ticket: '03a', Base: parent, Head: f.head, Tree: tree,
    MergeCommit: merge, Status: 'PASS', Closed: false, Extra: [],
  }))
  const before = f.g('rev-parse', 'master')
  assert.match(f.wf('resume', '03a'), /Recovered ticket 03a/)
  const closed = f.g('rev-parse', 'master')
  assert.notEqual(closed, before)
  assert.match(f.body(), /\*\*Status:\*\* done/)
  assert.match(f.wf('resume', '03a'), /Recovered ticket 03a/)
  assert.equal(f.g('rev-parse', 'master'), closed)
})

if (failures.length) {
  console.error(`\nContract differences (${failures.length})\n- ${failures.join('\n- ')}`)
  process.exitCode = 1
} else {
  console.log('PASS: workflow integration contract suite')
}
