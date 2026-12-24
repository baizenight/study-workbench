import {fixture,git} from './fixture.mjs'
import {writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const {repo,dir,g,wf}=fixture()
const snapshot=g('rev-parse','HEAD')
wf('doctor','-Json')
g('switch','-c','other')
wf('start','03a',false)
assert.equal(g('rev-parse','HEAD'),snapshot)
g('switch','master')
wf('start','03a')
writeFileSync(dir+'/unsaved.txt','keep')
wf('cleanup')
assert.equal(git(dir,'status','--porcelain'),'?? unsaved.txt')
assert.match(wf('status','-Json'),/Dirty.*1/)
git(dir,'switch','--detach')
wf('sync','03a',false)
assert.match(wf('status','-Json'),/Detached.*true/)
console.log('PASS: wrong branch, dirty files, cleanup preview and detached HEAD',repo)
