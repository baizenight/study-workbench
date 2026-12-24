param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('start', 'finish', 'list', 'status', 'sync', 'cleanup','doctor')]
  [string]$Action,

  [Parameter(Position = 1)]
  [string]$Ticket,

  [switch]$Json, [switch]$Apply, [switch]$DryRun,
  [switch]$SkipVerify
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$issuesDir = Join-Path $repo '.scratch\v1-foundation\issues'
$worktreesRoot = Join-Path (Split-Path -Parent $repo) ((Split-Path -Leaf $repo) + '-worktrees')

. "$PSScriptRoot/lib/workflow/environment.ps1"
. "$PSScriptRoot/lib/workflow/diagnostics.ps1"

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

Push-Location $repo
try {
  if ($Action -in 'start','finish','sync' -or $Apply) {
    Assert-PrimaryMaster
    Assert-CleanTree $repo
    Assert-WorkflowEnvironment
  }
  if ($Action -in 'sync','finish') {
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
    'finish' {
      $t = Resolve-Ticket $Ticket
      $existing = & git branch --list $t.Branch
      if (-not $existing) { throw "Branch $($t.Branch) not found. Inspect with: powershell -File scripts\ticket-worktree.ps1 list" }
      $wtExists = Test-Path $t.Dir
      $dirtyMain = & git status --porcelain
      if ($dirtyMain) { throw 'Main repository has uncommitted changes. Commit or clean them on master first.' }
      if ($wtExists) {
        $dirtyWt = & git -C $t.Dir status --porcelain
        if ($dirtyWt) { throw "Worktree $($t.Dir) has uncommitted changes. Commit them on $($t.Branch) first." }
      }
      $st = Get-TicketStatus $t.File
      if ($st -ne 'ready-to-merge') {
        throw "Ticket $($t.Number) Status is '$st'; finish requires 'ready-to-merge' (PM writes acceptance Comments and sets it on master first)."
      }
      Assert-BlockedDone $t.File
      $changedTickets = & git diff --name-only "master...$($t.Branch)" -- '.scratch/v1-foundation/issues'
      if ($LASTEXITCODE -ne 0) { throw 'git diff against master failed.' }
      if ($changedTickets) {
        throw "Branch $($t.Branch) modifies ticket files (forbidden): $($changedTickets -join ', '). Revert those changes on the branch first."
      }
      if ($DryRun) {
        Write-Output "Dry-run passed for ticket $($t.Number): clean trees, Status=ready-to-merge, Blocked by done, no ticket-file changes."
        Write-Output 'No verification, merge, or cleanup performed.'
        break
      }
      if ($wtExists) {
        if (-not $SkipVerify) {
          Write-Output "Running pnpm verify in $($t.Dir) ..."
          Push-Location $t.Dir
          try {
            & pnpm verify
            if ($LASTEXITCODE -ne 0) { throw 'pnpm verify failed. Fix the branch before finishing.' }
          }
          finally {
            Pop-Location
          }
        }
        else {
          Write-Output 'WARNING: -SkipVerify passed; record this skip and the reason in the ticket acceptance Comments.'
        }
      }
      else {
        if (-not $SkipVerify) {
          throw "Worktree directory missing: $($t.Dir). Restore it before finish (or pass -SkipVerify only with PM approval and note it in Comments)."
        }
      }
      & git checkout master
      if ($LASTEXITCODE -ne 0) { throw 'git checkout master failed' }
      $before = ((& git rev-parse HEAD) | Out-String).Trim()
      & git merge --no-ff $t.Branch -m "merge: ticket $($t.Number) ($($t.Slug))"
      if ($LASTEXITCODE -ne 0) {
        & git merge --abort 2>$null
        throw "Merge conflict while merging $($t.Branch) into master. Merge aborted; master is unchanged. Resolve in the worktree (sync), then run finish again."
      }
      if ($wtExists) {
        & git worktree remove $t.Dir --force
        if ($LASTEXITCODE -ne 0) { Write-Output "Warning: could not remove worktree $($t.Dir); remove it manually." }
      }
      & git branch -d $t.Branch
      if ($LASTEXITCODE -ne 0) { Write-Output "Warning: branch $($t.Branch) not deleted." }
      Set-TicketStatus $t.File 'ready-to-merge' 'done'
      & git add -- $t.File
      & git commit -m "docs: close ticket $($t.Number)" -- $t.File | Out-Null
      if ($LASTEXITCODE -ne 0) { Write-Output "Warning: merged but failed to commit Status=done for ticket $($t.Number); update it manually." }
      $after = ((& git rev-parse HEAD) | Out-String).Trim()
      Write-Output "Merged $($t.Branch) into master; ticket $($t.Number) Status -> done."
      Write-Output "  master: $before -> $after"
      break
    }
    'cleanup' { Invoke-WorkflowCleanup -Apply:$Apply; break }
  }
}
finally {
  Pop-Location
}
