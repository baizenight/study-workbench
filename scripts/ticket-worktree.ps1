param(
  [Parameter(Mandatory = $true, Position = 0)]
  [ValidateSet('start', 'finish', 'list')]
  [string]$Action,

  [Parameter(Position = 1)]
  [string]$Ticket
)

$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$issuesDir = Join-Path $repo '.scratch\v1-foundation\issues'
$worktreesRoot = Join-Path (Split-Path -Parent $repo) ((Split-Path -Leaf $repo) + '-worktrees')

function Resolve-Ticket([string]$num) {
  if (-not $num) { throw 'Ticket number is required, e.g. -Ticket 06' }
  $padded = $num.Trim().PadLeft(2, '0')
  $file = Get-ChildItem -Path $issuesDir -Filter "$padded-*.md" -File | Select-Object -First 1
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

Push-Location $repo
try {
  switch ($Action) {
    'list' {
      & git worktree list
      Write-Output ''
      Write-Output 'Branches:'
      & git branch -vv
    }
    'start' {
      $t = Resolve-Ticket $Ticket
      $existing = & git branch --list $t.Branch
      if ($existing) { throw "Branch $($t.Branch) already exists. Inspect with: powershell -File scripts\ticket-worktree.ps1 list" }
      if (Test-Path $t.Dir) { throw "Directory already exists: $($t.Dir)" }
      if (-not (Test-Path $worktreesRoot)) { New-Item -ItemType Directory -Path $worktreesRoot | Out-Null }
      & git worktree add -b $t.Branch $t.Dir master
      if ($LASTEXITCODE -ne 0) { throw 'git worktree add failed' }
      Write-Output ''
      Write-Output "Ticket $($t.Number) worktree ready"
      Write-Output "  Branch: $($t.Branch)"
      Write-Output "  Dir:    $($t.Dir)"
      Write-Output "  Ticket: $($t.File)"
      Write-Output ''
      Write-Output 'Open the implementation session IN THE WORKTREE DIR, run pnpm install there (Node 22 PATH), and commit to this branch only.'
    }
    'finish' {
      $t = Resolve-Ticket $Ticket
      $list = & git worktree list --porcelain
      $registeredPath = $null
      $currentPath = $null
      foreach ($line in $list) {
        if ($line -like 'worktree *') { $currentPath = $line.Substring(9) }
        elseif ($line -eq "branch refs/heads/$($t.Branch)") { $registeredPath = $currentPath }
      }
      if (-not $registeredPath) { throw "No worktree found for branch $($t.Branch). Check: powershell -File scripts\ticket-worktree.ps1 list" }
      $dirtyMain = & git status --porcelain
      if ($dirtyMain) { throw 'Main repository has uncommitted changes. Commit or clean them on master first.' }
      $dirtyWt = & git -C $registeredPath status --porcelain
      if ($dirtyWt) { throw "Worktree $registeredPath has uncommitted changes. Commit them on $($t.Branch) first." }
      & git checkout master
      if ($LASTEXITCODE -ne 0) { throw 'git checkout master failed' }
      $before = ((& git rev-parse HEAD) | Out-String).Trim()
      & git merge --no-ff $t.Branch -m "merge: ticket $($t.Number) ($($t.Slug))"
      if ($LASTEXITCODE -ne 0) {
        & git merge --abort 2>$null
        throw "Merge conflict while merging $($t.Branch) into master. Merge aborted; master is unchanged. Ask the PM session to resolve, then run finish again."
      }
      & git worktree remove $registeredPath --force
      if ($LASTEXITCODE -ne 0) { Write-Output "Warning: could not remove worktree $registeredPath; remove it manually." }
      & git branch -d $t.Branch
      if ($LASTEXITCODE -ne 0) { Write-Output "Warning: branch $($t.Branch) not deleted." }
      $after = ((& git rev-parse HEAD) | Out-String).Trim()
      Write-Output "Merged $($t.Branch) into master."
      Write-Output "  master: $before -> $after"
    }
  }
}
finally {
  Pop-Location
}
