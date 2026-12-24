function Get-WorkflowMergeTree([string]$Base,[string]$Head) {
  $out = @(& git -C $repo merge-tree --write-tree $Base $Head)
  if ($LASTEXITCODE -eq 1) { throw "Merge conflict. Sync in ticket worktree: $out" }
  if ($LASTEXITCODE -ne 0 -or $out[0] -notmatch '^[a-f0-9]{40,64}$') { throw 'git merge-tree failed' }
  return $out[0]
}

function Get-IntegrationPlan($t) {
  Assert-PrimaryMaster
  Assert-CleanTree $repo
  Assert-CleanTree $t.Dir
  Assert-BlockedDone $t.File
  $base = Read-EnvironmentGit rev-parse refs/heads/master
  $head = Read-EnvironmentGit rev-parse --verify "refs/heads/$($t.Branch)"
  if ((Read-EnvironmentGit -C $t.Dir symbolic-ref --short HEAD) -cne $t.Branch) { throw 'Wrong ticket worktree.' }
  $tree = Get-WorkflowMergeTree $base $head
  $fork = Read-EnvironmentGit merge-base $base $head
  if ($fork -eq $head) { throw 'No outstanding commit. Check resume before retrying.' }
  & node "$PSScriptRoot/protection.mjs" range $t.Branch $fork $head
  if ($LASTEXITCODE -ne 0) { throw 'Protected file checks failed.' }
  $changes = @(Read-EnvironmentGit diff --name-only --no-renames $fork $base)
  foreach ($path in $changes) {
    if ($path -notmatch '^\.scratch/v1-foundation/issues/[^/]+\.md$') { throw "Master changed. Sync and revalidate: $path" }
  }
  if (Read-EnvironmentGit diff --name-only --no-renames $fork $head -- .scratch) { throw 'Ticket branch changed PM files.' }
  [pscustomobject]@{Base=$base; Head=$head; Tree=$tree; Ticket=$t.Number}
}

function Assert-VerifiedMerge($j) {
  if (!$j.MergeCommit) {
    $j.MergeCommit = Read-EnvironmentGit rev-parse HEAD
  }
  foreach ($oid in $j.MergeCommit,$j.Head,$j.Base,$j.Tree) {
    if ($oid -cnotmatch '^[0-9a-f]{40,64}$') { throw 'Incomplete journal. Inspect the integration manually.' }
  }
  $actual = Read-EnvironmentGit show -s '--format=%P %T' $j.MergeCommit
  if ($actual -cne "$($j.Base) $($j.Head) $($j.Tree)") { throw "Merge parents or tree mismatch: $actual" }
  Read-EnvironmentGit merge-base --is-ancestor $j.MergeCommit master
}

function Save-WorkflowJournal($j) {
  $tmp = $journalPath + '.' + [guid]::NewGuid().ToString('N')
  [IO.File]::WriteAllText($tmp,($j | ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
  if ([IO.File]::Exists($journalPath)) { [IO.File]::Replace($tmp,$journalPath,$journalPath+'.bak') }
  else { [IO.File]::Move($tmp,$journalPath) }
}

function Invoke-Verification($j,[switch]$AfterMerge) {
  $mode='verify'
  $id=$j.Base
  if ($AfterMerge) { $mode='reverify'; $id=$j.MergeCommit }
  # Avoid Windows PowerShell's native JSON quoting and empty-array coercion.
  $extras = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject @($j.Extra) -Compress)))
  $skip = if ($j.Skip -and !$AfterMerge) { 'true' } else { 'false' }
  $out = & node "$PSScriptRoot/verify-cli.mjs" $mode $repo $id $j.Head $j.Tree $extras $skip
  if ($LASTEXITCODE -ne 0) { throw 'Workflow verification failed. Review the diagnostics before retrying.' }
  $result = $out | Select-Object -Last 1 | ConvertFrom-Json
  $expected = if ($skip -eq 'true') { 'PENDING' } else { 'PASS' }
  if ($result.status -cne $expected -or $result.tree -cne $j.Tree) { throw 'Verifier returned an unexpected tree or status.' }
  $j.Status=$expected
  $j.Audit=$result.audit
  Save-WorkflowJournal $j
}

function Write-IntegrationResult($t,$j) {
  Assert-VerifiedMerge $j
  $path=$t.File
  $original=[IO.File]::ReadAllText($path)
  $text=$original
  if ($j.Status -eq 'PASS') {
    $text = $text -replace '(?m)^\*\*Status:\*\* ready-to-merge','**Status:** done'
    $text = $text -replace '(?m)^\*\*Verification:\*\* pending','**Verification:** PASS'
    $text = $text -replace '(?m)^- \[ \] ','- [x] '
    $action='close'
  } elseif ($j.Status -eq 'PENDING') {
    $text += [Environment]::NewLine + '**Verification:** pending'
    $action='pending verification'
  } else { throw 'Verification incomplete.' }
  $text=$text.TrimEnd()+[Environment]::NewLine+"<!-- workflow-result: $(ConvertTo-Json -InputObject $j -Compress -Depth 6) -->"+[Environment]::NewLine
  $utf=[Text.UTF8Encoding]::new($false)
  Assert-CleanTree $repo
  [IO.File]::WriteAllText($path,$text,$utf)
  try {
    Read-EnvironmentGit commit -m "docs: $action ticket $($t.Number)" -- $path
  } catch {
    # Revert only our own uncommitted text, never unrelated edits or staged files.
    if ([IO.File]::ReadAllText($path) -ceq $text) { [IO.File]::WriteAllText($path,$original,$utf) }
    throw "Already merged $($j.MergeCommit), $action failed. Check status and run resume $($t.Number). $_"
  }
  $j.Closed=($j.Status -eq 'PASS')
  Save-WorkflowJournal $j
}

function Remove-ClosedWorktree($t,$j) {
  if (!$j.Closed -or (Get-TicketStatus $t.File) -ne 'done') { throw 'Unconfirmed close.' }
  try {
    if (!(Read-EnvironmentGit branch --list $t.Branch)) { return }
    if ((Read-EnvironmentGit rev-parse $t.Branch) -cne $j.Head) { throw 'Ticket branch moved.' }
    if (Test-Path -LiteralPath $t.Dir) {
      Assert-CleanTree $t.Dir
      if ((Read-EnvironmentGit -C $t.Dir symbolic-ref --short HEAD) -cne $t.Branch) { throw 'Different checkout.' }
      if (Read-EnvironmentGit -C $t.Dir ls-files --others --ignored --exclude-standard --directory) { throw 'Inspect ignored files before cleanup.' }
      Read-EnvironmentGit worktree remove $t.Dir
    }
    Read-EnvironmentGit branch -d $t.Branch
  } catch { Write-Warning "done; cleanup deferred: $_" }
}

function Resume-Integration($t,$j) {
  if (!$j -or $j.Ticket -cne $t.Number -or $j.Status -notin 'PASS','PENDING') { throw 'No recoverable verification. Inspect status.' }
  Assert-VerifiedMerge $j
  $st=Get-TicketStatus $t.File
  $record=Get-WorkflowApproval $t.File
  if ($record.ReviewedHead -cne $j.Head -or $record.SpecHash -cne (Get-WorkflowSpecHash $t.File)) { throw 'Recovery approval mismatch.' }
  if ($st -eq 'done') {
    if ($j.Status -ne 'PASS' -or !([IO.File]::ReadAllText($t.File).Contains($j.MergeCommit))) { throw 'Missing matching closure evidence.' }
    $j.Closed=$true
    Save-WorkflowJournal $j
  } elseif ($st -eq 'ready-to-merge' -and !$j.Closed) {
    Assert-BlockedDone $t.File
    if ($j.Status -eq 'PENDING') {
      $before = Read-EnvironmentGit rev-parse HEAD
      Invoke-Verification $j -AfterMerge
      Assert-PrimaryMaster
      if ((Read-EnvironmentGit rev-parse HEAD) -cne $before) { throw 'Master moved. Inspect before closing.' }
    }
    Write-IntegrationResult $t $j
  } else { throw 'Journal and ticket disagree. Inspect manually.' }
  Remove-ClosedWorktree $t $j
  Write-Output "Recovered ticket $($t.Number) at $($j.MergeCommit)"
}

function Invoke-WorkflowIntegration($t,[switch]$DryRun,[switch]$SkipVerify,[switch]$Resume,[string]$Reason,[string]$ApprovedBy,[string]$FollowUp) {
  $common=Join-Path $repo ".git"
  $dir=Join-Path $common 'workflow-recovery'
  $journalPath=Join-Path $dir "$($t.Number).json"
  $old=$null
  if (Test-Path -LiteralPath $journalPath) { $old=ConvertFrom-WorkflowJson ([IO.File]::ReadAllText($journalPath)) }
  if ($Resume) { Resume-Integration $t $old; return }
  $plan=Get-IntegrationPlan $t
  $approval=Assert-WorkflowApproval $t
  if ((Get-TicketStatus $t.File) -ne 'ready-to-merge') { throw 'finish requires ready-to-merge.' }
  if ($SkipVerify) {
    if (!$approval.SkipReason -or $Reason -cne $approval.SkipReason -or $ApprovedBy -cne $approval.SkipApprovedBy -or
      $FollowUp -cne $approval.SkipFollowUp -or [DateTimeOffset]::Parse($approval.SkipExpiresUtc) -le [DateTimeOffset]::UtcNow) {
      throw 'SkipVerify requires a matching unexpired reason, approver and follow-up.'
    }
    if ($old.Head -eq $plan.Head -and $old.Status -in 'FAILED','RUNNING') { throw 'Known failure or incomplete attempt. Run full verification.' }
  }
  if ($DryRun) { Write-Output "Reviewed-HEAD=$($plan.Head) Final-tree=$($plan.Tree)"; return }
  [void][IO.Directory]::CreateDirectory($dir)
  $extra=@([regex]::Matches([IO.File]::ReadAllText($t.File),'(?m)^\*\*Verify-Script:\*\* +(\S+)') | ForEach-Object { $_.Groups[1].Value })
  $j=[ordered]@{Version=1;Ticket=$t.Number;Base=$plan.Base;Head=$plan.Head;Tree=$plan.Tree;Extra=$extra
    Audit=$null;MergeCommit=$null;Closed=$false;Status='RUNNING';Skip=[bool]$SkipVerify;Reason=$Reason;ApprovedBy=$ApprovedBy;FollowUp=$FollowUp
    StartedUtc=[DateTime]::UtcNow.ToString('o');ReviewedBase=$approval.ReviewedBase}
  Save-WorkflowJournal $j
  try { Invoke-Verification $j }
  catch { $j.Status='FAILED'; Save-WorkflowJournal $j; throw }
  $again=Get-IntegrationPlan $t
  if ($again.Base -cne $j.Base -or $again.Head -cne $j.Head -or $again.Tree -cne $j.Tree) { throw 'Refs changed during verification.' }
  $null=Assert-WorkflowApproval $t
  Read-EnvironmentGit merge --no-ff --no-commit $j.Head
  if ((Read-EnvironmentGit rev-parse HEAD) -cne $j.Base -or (Read-EnvironmentGit rev-parse MERGE_HEAD) -cne $j.Head -or
      (Read-EnvironmentGit write-tree) -cne $j.Tree -or (Read-EnvironmentGit rev-parse $t.Branch) -cne $j.Head) {
    throw 'Merge changed before commit. Inspect staged changes manually.'
  }
  $detail="Verification: $($j.Status) / Reviewed-HEAD: $($j.Head) / Reviewed-Base: $($approval.ReviewedBase) / Tree: $($j.Tree)"
  if ($SkipVerify) { $detail+=" / SKIPPED pnpm verify: $Reason / $ApprovedBy / $FollowUp" }
  Read-EnvironmentGit commit -m "merge: ticket $($t.Number) ($($t.Slug))" -m $detail
  Assert-VerifiedMerge $j
  Save-WorkflowJournal $j
  Write-IntegrationResult $t $j
  if (!$j.Closed) { Write-Warning "SKIPPED, pending. Run resume $($t.Number) to verify."; return }
  Remove-ClosedWorktree $t $j
  Write-Output "Ticket $($t.Number) done, merge $($j.MergeCommit)"
}
