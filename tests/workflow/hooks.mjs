import assert from 'node:assert/strict'
import {mkdirSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fixture, git, run} from './fixture.mjs'

const goodMessage = 'feat: implement feature (ticket 03a)'

function stage(cwd, path) {
  const dest = join(cwd, path)
  mkdirSync(dirname(dest), {recursive: true})
  writeFileSync(dest, 'temporary workflow test\n')
  git(cwd, 'add', '--', path)
}

function reject(cwd, message) {
  const before = git(cwd, 'rev-parse', 'HEAD')
  const index = git(cwd, 'write-tree')
  run(cwd, 'git', ['commit', '-m', message], false)
  assert.equal(git(cwd, 'rev-parse', 'HEAD'), before, 'denied commit moved HEAD')
  assert.equal(git(cwd, 'write-tree'), index, 'denied commit modified the staged content')
}

function denyPaths(cwd, paths, message) {
  for (const path of paths) {
    stage(cwd, path)
    reject(cwd, message)
    // Keep generated files in this disposable fixture, out of the index.
    git(cwd, 'restore', '--staged', '--', path)
    console.log('PASS denied', path)
  }
}

const {repo, dir, issue, body, g, wf} = fixture()
assert.equal(g('config', 'core.hooksPath'), '.githooks')
writeFileSync(issue, body().replace('## Comments', '**Allow-Path:** docs/agents/test.md\n\n## Comments'))
g('add', '--', issue)
g('commit', '-m', 'docs: authorize one governance path')
wf('start', '03a')
assert.equal(git(dir, 'branch', '--show-current'), 'ticket/03a-example')
console.log('PASS PM ticket records and real linked worktree')

stage(dir, 'src/中文 路径.ts')
reject(dir, 'feat: no ticket ID')
reject(dir, 'feat: wrong ticket ID (ticket 03)')
reject(dir, 'feat: wrong suffix (ticket 03b)')
git(dir, 'commit', '-m', goodMessage)
assert.equal(git(dir, 'log', '-1', '--format=%s'), goodMessage)
console.log('PASS ticket ID required, exact suffix matched')

stage(dir, 'docs/agents/test.md')
git(dir, 'commit', '-m', 'docs: allowed governance exception (ticket 03a)')
wf('submit', '03a')
console.log('PASS exact allow path accepted by hooks and submit')

stage(dir, 'docs/agents/test.md.bak')
reject(dir, goodMessage)
git(dir, 'commit', '--no-verify', '-m', goodMessage)
const main = g('rev-parse', 'master')
const head = git(dir, 'rev-parse', 'HEAD')
assert.equal(git(dir, 'status', '--porcelain'), '')
wf('submit', '03a', false)
assert.equal(g('rev-parse', 'master'), main)
assert.equal(git(dir, 'rev-parse', 'HEAD'), head)
console.log('PASS prefix match denied, submit catches explicit hook bypass')

denyPaths(dir, [
  '.scratch/v1-foundation/spec.md',
  'AGENTS.md',
  'docs/agents/new-rule.md',
  '.githooks/other',
  'scripts/lib/workflow/other.ps1',
], goodMessage)
denyPaths(repo, ['src/other.ts', 'scripts/other.mjs', 'tests/other.test.ts'], 'docs: no direct master source')
console.log('PASS local hook protection', repo)
