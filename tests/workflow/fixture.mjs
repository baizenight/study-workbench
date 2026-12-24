import {spawnSync} from 'node:child_process'
import {mkdtempSync, mkdirSync, readdirSync, writeFileSync, readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'


export const source = fileURLToPath(new URL('../../', import.meta.url))
export function run(cwd, cmd, args, ok = true, env = {}) {
  const r = spawnSync(cmd,args,{cwd,encoding:'utf8',windowsHide:true,env:{...process.env,...env}})
  if (r.error) throw r.error
  if ((ok && r.status !== 0) || (!ok && !r.status))
    throw Error([cwd,cmd,...args,r.status,r.stdout,r.stderr].join('\n'))
  return r.stdout.trim()
}
export const git=(cwd,...args)=>run(cwd,'git',args)
export function fixture(){
  const root=mkdtempSync(join(tmpdir(),'workflow 测试 '))
  const repo=join(root,'project'), dir=join(root,'project-worktrees','03a-example')
  const issue=join(repo,'.scratch/v1-foundation/issues/03a-example.md')
  mkdirSync(resolve(issue,'..'),{recursive:true})
  const ticket='**Blocked by:** none\n\n**Status:** ready-for-agent\n\n- [ ] Test\n\n## Comments\n'
  writeFileSync(issue,ticket)
  for (const folder of ['scripts','scripts/lib/workflow','.githooks']) {
    mkdirSync(join(repo,folder),{recursive:true})
    for(const file of folder==='scripts'?['ticket-worktree.ps1']:readdirSync(join(source,folder))){
      writeFileSync(join(repo,folder,file),readFileSync(join(source,folder,file)))
    }
  }
  writeFileSync(join(repo,'.gitignore'),'node_modules/\n')
  const g=(...args)=>git(repo,...args)
  g('init','-b','master')
  g('config','user.name','Test')
  g('config','user.email','test@local.invalid')
  g('config','core.hooksPath','.githooks')
  g('add','.')
  g('commit','--no-verify','-m','docs: initialize')
  const wf=(...args)=>run(repo,'powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','scripts/ticket-worktree.ps1',...args.filter(x=>x!==false)],!args.includes(false))
  return {root,repo,dir,issue,g,wf,body:()=>readFileSync(issue,'utf8')}
}
