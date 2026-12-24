param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('start', 'finish', 'list', 'status', 'sync', 'cleanup','doctor','approve','resume','submit')]
  [string]$Action,

  [Parameter(Position = 1)]
  [string]$Ticket,

  [switch]$Json, [switch]$Apply, [switch]$DryRun,
  [switch]$SkipVerify,
  [string]$ReviewedHead, [string]$ReviewedBase, [string]$Reviewer, [string]$Evidence,
  [string]$Reason, [string]$ApprovedBy, [string]$FollowUp, [string]$ExpiresUtc
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$issuesDir = Join-Path $repo '.scratch\v1-foundation\issues'
$worktreesRoot = Join-Path (Split-Path -Parent $repo) ((Split-Path -Leaf $repo) + '-worktrees')

. "$PSScriptRoot/lib/workflow/environment.ps1"
. "$PSScriptRoot/lib/workflow/diagnostics.ps1"
. "$PSScriptRoot/lib/workflow/review.ps1"
. "$PSScriptRoot/lib/workflow/integration.ps1"


function Assert-CleanTree($dir) {
  if (!(Test-Path -LiteralPath $dir -PathType Container)) { throw "Missing: $dir" }
  if (Read-EnvironmentGit -C $dir status --porcelain) { throw "Uncommitted changes in $dir" }
}

function Resolve-IssueFile([string]$num) {
  if ($num -notmatch '^(?:[0-9]|[0-9]{2}[a-z]?)$') { throw "Invalid ticket: $num" }
  $padded = $num.Trim().PadLeft(2, '0')
  return Get-ChildItem -Path $issuesDir -Filter "$padded-*.md" -File | Select-Object -First 1
}

function Resolve-Ticket([string]$num) {
  if (-not $num) { throw 'Ticket number is required, e.g. -Ticket 06 or 03a' }
  $padded = $num.Trim().PadLeft(2, '0')
  $file = Resolve-IssueFile $padded
  if (-not $file) { throw "No ticket file found for '$padded' in $issuesDir" }
  $slug = $file.BaseName.Substring($file.BaseName.IndexOf('-') + 1)
  return [pscustomobject]@{
    Number = $padded
    Slug   = $slug
    Branch = "ticket/$padded-$slug"
    Dir    = (Join-Path $worktreesRoot "$padded-$slug")
    File   = $file.FullName
  }
}

function Get-TicketStatus([string]$path) {
  $text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $m = [regex]::Match($text, '(?m)^\*\*Status:\*\*\s*(\S+)')
  if ($m.Success) { return $m.Groups[1].Value.Trim() }
  return ''
}

function Get-BlockedBy([string]$path) {
  $text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $m = [regex]::Match($text, '(?m)^\*\*Blocked by:\*\*\s*(.+)$')
  if (-not $m.Success) { return @() }
  $line = $m.Groups[1].Value.Trim()
  if ($line -match '^(?i)none') { return @() }
  # Ignore explanatory parentheticals so notes like "（用户确认在 03a 后插入）" are not treated as blockers.
  $line = [regex]::Replace($line, '\uFF08[^\uFF09]*\uFF09|\([^)]*\)', '')
  $found = [regex]::Matches($line, '(?<![0-9A-Za-z])([0-9]{2}[a-zA-Z]?)(?![0-9A-Za-z])') |
    ForEach-Object { $_.Groups[1].Value } |
    Select-Object -Unique
  return @($found)
}

function Set-TicketStatus([string]$path, [string]$from, [string]$to) {
  $text = [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8)
  $pattern = '(\*\*Status:\*\*\s*)' + [regex]::Escape($from)
  if ($text -notmatch $pattern) {
    throw "Cannot change Status '$from' -> '$to': expected line not found in $path"
  }
  $updated = [regex]::Replace($text, $pattern, ('${1}' + $to))
  [IO.File]::WriteAllText($path, $updated, (New-Object System.Text.UTF8Encoding($false)))
}

function Assert-BlockedDone([string]$path) {
  foreach ($b in (Get-BlockedBy $path)) {
    $bf = Resolve-IssueFile $b
    if (-not $bf) { throw "Blocked by ticket '$b' not found in $issuesDir" }
    $st = Get-TicketStatus $bf.FullName
    if ($st -ne 'done') {
      throw "Blocked by ticket $b is not done yet (Status=$st). Finish dependencies first."
    }
  }
}

$previousEncoding=[Console]::OutputEncoding
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
Push-Location $repo
$lock=$null
try {
  if ($DryRun -and $Action -ne 'finish') { throw 'DryRun is for finish only.' }
  if ($SkipVerify -and $Action -notin 'approve','finish') { throw 'SkipVerify is for approve/finish only.' }
  if ($Action -in 'start','finish','sync','approve','resume','submit' -or $Apply) {
    if (!$DryRun -and $Action -ne 'submit') {
      $common=Join-Path $repo ".git"
      $lock=[IO.File]::Open((Join-Path $common 'workflow.lock'),'OpenOrCreate','ReadWrite','None')
      $lock.SetLength(0)
      $payload=[Text.Encoding]::UTF8.GetBytes("$PID $Action $Ticket")
      $lock.Write($payload,0,$payload.Length)
      $lock.Flush()
    }
    Assert-PrimaryMaster
    Assert-CleanTree $repo
    Assert-WorkflowEnvironment
  }
  if ($Action -in 'sync','finish','approve') {
    $target = Resolve-Ticket $Ticket
    Assert-CleanTree $target.Dir
    if ((Read-EnvironmentGit -C $target.Dir rev-parse --abbrev-ref HEAD) -cne $target.Branch) { throw "Wrong branch in $($target.Dir)" }
  }
  switch ($Action) {
    'list' {
      & git worktree list
      Write-Output ''
      Write-Output 'Branches:'
      & git branch -vv
      break
    }
    'doctor' { Write-WorkflowDoctor -Json:$Json; break }
    'submit' {
      $t=Resolve-Ticket $Ticket
      if ((Get-TicketStatus $t.File) -notin 'in-progress','needs-rework','in-review','ready-to-merge') { throw 'Ticket is not active.' }
      Get-IntegrationPlan $t | ConvertTo-Json
      break
    }
    'approve' {
      if ([bool]$SkipVerify -ne [bool]$Reason) { throw 'SkipVerify requires -Reason and explicit flag.' }
      $null=Get-IntegrationPlan $target
      Invoke-WorkflowApproval $Ticket $ReviewedHead $ReviewedBase $Reviewer $Evidence $Reason $ApprovedBy $FollowUp $ExpiresUtc
      break
    }
    'status' { Write-WorkflowStatus -Json:$Json; break }
    'start' {
      $t = Resolve-Ticket $Ticket
      $existing = & git branch --list $t.Branch
      if ($existing) { throw "Branch $($t.Branch) already exists. Inspect with: powershell -File scripts\ticket-worktree.ps1 list" }
      if (Test-Path $t.Dir) { throw "Directory already exists: $($t.Dir)" }
      $dirtyMain = & git status --porcelain
      if ($dirtyMain) { throw 'Main repository has uncommitted changes. Commit or clean them on master first.' }
      $st = Get-TicketStatus $t.File
      if ($st -eq 'split') { throw "Ticket $($t.Number) is split; start one of its slice tickets instead." }
      if ($st -eq 'in-progress') {
        $last = Read-EnvironmentGit log -1 --format=%s -- $t.File
        if ($last -ne "docs: start ticket $($t.Number)") { throw 'Inspect missing worktree before continuing.' }
        Write-Output 'Continuing interrupted start (existing in-progress ticket).'
      } elseif ($st -ne 'ready-for-agent') { throw "Ticket $($t.Number) Status is '$st'; start requires 'ready-for-agent'." }
      Assert-BlockedDone $t.File
      if ($st -eq 'ready-for-agent') {
      Set-TicketStatus $t.File 'ready-for-agent' 'in-progress'
      & git add -- $t.File
      & git commit -m "docs: start ticket $($t.Number)" -- $t.File | Out-Null
      if ($LASTEXITCODE -ne 0) { throw 'Failed to commit ticket start status on master.' }
      }
      if (-not (Test-Path $worktreesRoot)) { New-Item -ItemType Directory -Path $worktreesRoot | Out-Null }
      & git worktree add -b $t.Branch $t.Dir master
      if ($LASTEXITCODE -ne 0) { throw 'Ticket remains in-progress. Inspect branch and path with status, then retry start if both absent.' }
      Write-Output ''
      Write-Output "Ticket $($t.Number) worktree ready (Status -> in-progress)"
      Write-Output "  Branch: $($t.Branch)"
      Write-Output "  Dir:    $($t.Dir)"
      Write-Output "  Ticket: $($t.File)"
      Write-Output ''
      Write-Output 'Open the implementation session IN THE WORKTREE DIR, run pnpm install there (Node 22 PATH), and commit to this branch only. Do not edit ticket files on the branch.'
      break
    }
    'sync' {
      $t = Resolve-Ticket $Ticket
      $existing = & git branch --list $t.Branch
      if (-not $existing) { throw "Branch $($t.Branch) not found." }
      if (-not (Test-Path $t.Dir)) { throw "Worktree directory not found: $($t.Dir)" }
      $dirtyWt = & git -C $t.Dir status --porcelain
      if ($dirtyWt) { throw "Worktree $($t.Dir) has uncommitted changes. Commit or stash them before syncing." }
      & git -C $t.Dir merge master
      if ($LASTEXITCODE -ne 0) {
        & git -C $t.Dir merge --abort 2>$null
        throw "Merge conflict while syncing master into $($t.Branch). Merge aborted; resolve conflicts in the worktree then retry."
      }
      Write-Output "Synced master into $($t.Branch)."
      break
    }
    'resume' {
      $t=Resolve-Ticket $Ticket
      Invoke-WorkflowIntegration $t -Resume
      break
    }
    'finish' {
      $t = Resolve-Ticket $Ticket
      Assert-BlockedDone $t.File
      Invoke-WorkflowIntegration $t -DryRun:$DryRun -SkipVerify:$SkipVerify -Reason $Reason -ApprovedBy $ApprovedBy -FollowUp $FollowUp
      break
    }
    'cleanup' { Invoke-WorkflowCleanup -Apply:$Apply; break }
  }
}
finally {
  if ($lock) { $lock.Dispose() }
  Pop-Location
  [Console]::OutputEncoding=$previousEncoding
}
