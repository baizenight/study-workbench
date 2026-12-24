import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'
import {fixture,git} from './fixture.mjs'
import {readFileSync,writeFileSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import assert from 'node:assert/strict'

function setup(skip=false, script='node -v'){
  const f=fixture()
  const {g,repo,issue,dir,wf}=f
  writeFileSync(join(repo,'review.md'),'Spec PASS\nStandards PASS\n')
  writeFileSync(join(repo,'package.json'),JSON.stringify({name:'workflow-test',version:'1.0.0',scripts:{verify:script}}))
  writeFileSync(join(repo,'pnpm-lock.yaml'),"lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n  excludeLinksFromLockfile: false\n\nimporters:\n\n  .: {}\n")
  g('add','.')
  g('commit','--no-verify','-m','docs: fixture baseline')
  wf('start','03a')
  writeFileSync(join(dir,'file.txt'),'ok')
  git(dir,'add','.')
  git(dir,'commit','-m','feat: test (ticket 03a)')
  const {Base,Head}=JSON.parse(wf('submit','03a'))
  writeFileSync(issue,f.body().replace('in-progress','in-review'))
  g('commit','-am','docs: begin review')
  const flags=skip?['-SkipVerify','-Reason','external outage','-ApprovedBy','PM','-FollowUp','verify tomorrow']:[]
  wf('approve','03a','-ReviewedHead',Head,'-ReviewedBase',Base,'-Reviewer','PM','-Evidence','review.md',
     ...flags,...(skip?['-ExpiresUtc',new Date(Date.now()+86400000).toISOString()]:[]))
  return {...f,flags}
}

for(const pending of [false,true]){
  const {repo,g,wf,body,flags,dir}=setup(pending)
  const before=g('rev-parse','HEAD')
  const plan=wf('finish','03a','-DryRun',...flags)
  assert.equal(g('rev-parse','HEAD'),before)
  if(pending) {
    wf('finish','03a',...flags)
    assert.match(body(),/Verification:\*\* pending/)
    assert.doesNotMatch(body(),/Status:\*\* done/)
  } else {
    const hook=join(repo,'.git/hooks/commit-msg')
    g('config','core.hooksPath','.git/hooks')
    writeFileSync(hook,'#!/bin/sh\nif grep -q "^docs: close" "$1"; then exit 1; fi\n')
    wf('finish','03a',false)
    assert.equal(g('status','--porcelain'),'')
    g('config','core.hooksPath','.githooks')
  }
  assert.ok(existsSync(dir))
  const journal=()=>JSON.parse(readFileSync(join(repo,'.git/workflow-recovery/03a.json'),'utf8'))
  const {MergeCommit,Tree}=journal()
  assert.ok(plan.includes(Tree))
  assert.equal(g('rev-parse',MergeCommit+'^{tree}'),Tree)
  wf('resume','03a')
  assert.equal(journal().Status,'PASS')
  assert.match(body(),/Status:\*\* done/)
  assert.doesNotMatch(body(),/Verification:\*\* pending/)
  const closed=g('rev-parse','HEAD')
  wf('resume','03a')
  assert.equal(g('rev-parse','HEAD'),closed)
  assert.equal(g('rev-list','--count','--merges','master'),'1')
  console.log('PASS',pending?'exception and reverify':'post-merge close failure and recovery')
}

const f=setup(false,'node -e "setTimeout(()=>{},8500)"')
const start=f.g('rev-parse','master')
const proc=spawn('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/ticket-worktree.ps1','finish','03a'],{cwd:f.repo,windowsHide:true})
const finished=new Promise(resolve=>proc.on('close',resolve))
let stderr=''
proc.stderr.on('data',part=>{stderr+=part})
for(let i=0;i<160&&!existsSync(join(f.repo,'.git/workflow-recovery/03a.json'));i++) await delay(200)
assert.ok(existsSync(join(f.repo,'.git/workflow-recovery/03a.json')),stderr)
f.wf('finish','03a',false)
writeFileSync(join(f.dir,'late.txt'),'new work')
git(f.dir,'add','.')
git(f.dir,'commit','-m','fix: subsequent work (ticket 03a)')
assert.notEqual(await finished,0)
assert.match(stderr,/Refs changed|Reviewed-HEAD/)
assert.equal(f.g('rev-parse','master'),start)
console.log('PASS concurrent finish and head drift')
