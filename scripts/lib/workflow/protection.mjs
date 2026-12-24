import {execFileSync,spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'

function git(...args) {
  return execFileSync('git',args,{encoding:'utf8',windowsHide:true,maxBuffer:16*1024*1024})
}
const ticket=/^ticket\/(\d{2}[a-z]?)-[a-z0-9-]+$/
const governance=/^(?:AGENTS\.md$|\.gitattributes$|\.githooks\/|docs\/agents\/|scripts\/(?:lib\/workflow\/|ticket-worktree\.ps1$)|tests\/workflow\/)/i
const primary=/^(?:src\/|scripts\/|tests\/|\.githooks\/|\.gitattributes$|(?:package\.json|pnpm-workspace\.yaml|pnpm-lock\.yaml|tsconfig\.json|vite\.config\.ts|vitest\.config\.ts|index\.html)$)/i

function checkPaths(branch, revisions) {
  const paths=git('diff','--no-renames','--name-only','-z',...revisions,'--').split('\0').filter(Boolean)
  if(branch==='master'){
    const blocked=paths.filter(p=>primary.test(p))
    if(blocked.length) throw Error('No direct engineering commits on master: '+blocked.join(', '))
    return
  }
  if(!ticket.test(branch)) throw Error('Expected master or ticket/NN-slug')
  const protectedPaths=paths.filter(p=>governance.test(p)||/^\.scratch\//i.test(p))
  if(!protectedPaths.length) return
  const file='.scratch/v1-foundation/issues/'+branch.slice('ticket/'.length)+'.md'
  const text=git('show','refs/heads/master:'+file).split(/^## Comments\s*$/m)[0]
  const allowed=new Set([...text.matchAll(/^\*\*Allow-Path:\*\*[ \t]+([^\r\n]+)$/gm)].map(m=>m[1].trim()))
  const blocked=protectedPaths.filter(p=>/^\.scratch\//i.test(p)||!allowed.has(p))
  if(blocked.length) throw Error('Protected paths require exact PM approval: '+blocked.join(', '))
}

function main([mode,file,base,head]){
  if(mode==='range'){
    if(!ticket.test(file)||![base,head].every(v=>/^[a-f0-9]{40,64}$/.test(v))) throw Error('Invalid review range')
    checkPaths(file,[base,head])
    return
  }
  const branch=git('symbolic-ref','--short','HEAD').trim()
  const merge=spawnSync('git',['rev-parse','-q','--verify','MERGE_HEAD'],{windowsHide:true})
  if(merge.status===0) return // sync and verified --no-commit merges have an actual second parent
  if(merge.status!==1) throw Error('Cannot inspect merge state')
  if(mode==='pre-commit') return checkPaths(branch,['--cached'])
  if(mode!=='commit-msg'||!file) throw Error('Unexpected workflow hook invocation')
  const number=ticket.exec(branch)?.[1]
  if(number){
    const subject=readFileSync(file,'utf8').split(/\r?\n/)[0]
    const tags=[...subject.matchAll(/\(ticket (\d{2}[a-z]?)\)/g)]
    if(tags.length!==1||tags[0][1]!==number) throw Error('Commit subject must include (ticket '+number+')')
  }
}
try { main(process.argv.slice(2)) }
catch(error) { console.error('workflow: '+error.message); process.exitCode=1 }
