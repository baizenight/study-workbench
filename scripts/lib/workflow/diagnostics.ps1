# WF-18. All Git arguments below are fixed tokens or object IDs. Pass directory
# separately to avoid encoding / quoting paths through the PowerShell pipeline.
function Invoke-InventoryGit([string]$Directory, [string]$Arguments) {
  $p = New-Object Diagnostics.Process
  $p.StartInfo.FileName = 'git.exe'
  $p.StartInfo.WorkingDirectory = $Directory
  $p.StartInfo.Arguments = "--no-optional-locks -c core.quotepath=false $Arguments"
  $p.StartInfo.UseShellExecute = $false
  $p.StartInfo.CreateNoWindow = $true
  $p.StartInfo.RedirectStandardOutput = $true
  $p.StartInfo.RedirectStandardError = $true
  $p.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
  $p.StartInfo.StandardErrorEncoding = [Text.Encoding]::UTF8
  try {
    [void]$p.Start()
    $stderr = $p.StandardError.ReadToEndAsync()
    $result = $p.StandardOutput.ReadToEnd()
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { throw "git $Arguments ($Directory): $($stderr.Result.Trim())" }
    if ($Arguments -like 'worktree prune*') { return $stderr.Result.Trim() }
    return $result
  } finally { $p.Dispose() }
}

function Get-WorkflowTrees {
  $records = (Invoke-InventoryGit $repo 'worktree list --porcelain -z').Split([char]0)
  foreach ($record in $records) {
    if (!$record) { continue }
    $key, $value = $record -split ' ', 2
    switch ($key) {
      'worktree' {
        $tree = [pscustomobject]@{
          Directory = [IO.Path]::GetFullPath($value)
          Head = ''; Branch = ''; Detached = $false; Locked = $false; Prunable = $false
          Ahead = $null; Behind = $null; Dirty = $null; Files = @(); Notices = @()
        }
        $tree
      }
      'HEAD' { $tree.Head = $value }
      'branch' { $tree.Branch = $value -creplace '^refs/heads/', '' }
      'detached' { $tree.Detached = $true; $tree.Notices += 'detached: 核实归属' }
      'locked' { $tree.Locked = $true; $tree.Notices += 'locked: 保持锁定' }
      'prunable' { $tree.Prunable = $true; $tree.Notices += 'prunable: 核实目录和卷是否离线' }
    }
  }
}

function Update-TreeInspection($Tree, [string]$Master) {
  try {
    $path = $Tree.Directory
    if (!(Test-Path -LiteralPath (Join-Path $path '.git') -ErrorAction Stop)) { throw '缺少工作树或 .git，检查路径并恢复' }
    if ($Tree.Head -cnotmatch '^[0-9a-f]{40,64}$') { throw '无法识别 HEAD' }
    $head = $Tree.Head
    $counts = (Invoke-InventoryGit $repo "rev-list --left-right --count $Master...$head").Trim() -split '\s+'
    $Tree.Behind = [int]$counts[0]
    $Tree.Ahead = [int]$counts[1]
    $changed = (Invoke-InventoryGit $repo "diff --no-renames --name-only -z $Master...$head").Split([char]0)
    $dirty = (Invoke-InventoryGit $path 'status --porcelain=v1 --no-renames -z --untracked-files=all').Split([char]0)
    $names = @($dirty | Where-Object { $_ } | ForEach-Object { $_.Substring(3) })
    $Tree.Files = @(($changed + $names) | Where-Object { $_ } | Sort-Object -Unique)
    $Tree.Dirty = $names.Count
    if ($Tree.Dirty) { $Tree.Notices += 'dirty: 提交前检查改动' }
    if ($Tree.Behind) { $Tree.Notices += 'behind: 送审前检查主干变化' }
  } catch { $Tree.Notices += "未知: $($_.Exception.Message)" }
}

function Write-WorkflowStatus([switch]$Json) {
  $master = (Invoke-InventoryGit $repo 'rev-parse --verify refs/heads/master').Trim()
  $merges = (Invoke-InventoryGit $repo 'log --first-parent --merges --format=%P master') -split '\r?\n'
  $merged = @{}
  foreach ($parents in $merges) {
    if ($parents -match '^[0-9a-f]+ ([0-9a-f]+)$') { $merged[$Matches[1]] = $true }
  }
  $trees = @(Get-WorkflowTrees)
  $byBranch = @{}
  $owners = @{}
  foreach ($tree in $trees) {
    Update-TreeInspection $tree $master
    if (!$tree.Branch) { continue }
    $byBranch[$tree.Branch] = $tree
    if ($tree.Branch -notlike 'ticket/*') { continue }
    foreach ($name in $tree.Files) { if (!$owners.ContainsKey($name)) { $owners[$name] = @() }; $owners[$name] += $tree.Branch }
  }
  $shared = @(foreach ($name in ($owners.Keys | Sort-Object)) {
    if (@($owners[$name]).Count -gt 1) { [pscustomobject]@{ File = $name; Branches = @($owners[$name]) } }
  })
  $tickets = @(foreach ($file in (Get-ChildItem -LiteralPath $issuesDir -Filter '*.md' -File | Sort-Object Name)) {
    $num = $file.BaseName.Split('-')[0]
    $entry = Resolve-Ticket $num
    $st = Get-TicketStatus $file.FullName
    $blockers = @(Get-BlockedBy $file.FullName)
    $waiting = @(foreach ($id in $blockers) {
      $dep = Resolve-IssueFile $id
      if (!$dep -or (Get-TicketStatus $dep.FullName) -ne 'done') { $id }
    })
    $tree = $byBranch[$entry.Branch]
    $notes = @()
    $active = $st -in 'in-progress','needs-rework','in-review','ready-to-merge'
    if ($waiting.Count) { $notes += "等待 $($waiting -join ',')" }
    if ($st -eq 'needs-rework') { $notes += '修复后重新送审' }
    if ($st -eq 'in-review') { $notes += '等待双轴审核' }
    if ($active -and !$tree) { $notes += '阻塞: 工作树缺失或分支不符，请恢复' }
    if ($tree) {
      if ($tree.Directory -ne $entry.Dir) { $notes += '阻塞: 目录与预期不符' }
      if ($null -eq $tree.Dirty) { $notes += '阻塞: 工作树状态未知' }
      if ($st -eq 'done') { $notes += '已关票，核实残留工作树' }
      if ($active -and $merged[$tree.Head]) { $notes += "已合并，核查 resume $num，禁止重复合并" }
    }
    if ([IO.File]::ReadAllText($file.FullName) -match '(?im)^\**Verification:\**[ \t]*pending\b') {
      $notes += "待补验 resume $num"
    }
    $frontier = $st -eq 'ready-for-agent' -and !$waiting.Count -and !$tree
    [pscustomobject]@{
      Ticket = $num; Status = $st; BlockedBy = $blockers; Frontier = $frontier
      Branch = $entry.Branch; Directory = $entry.Dir; Notices = $notes
    }
  })
  if ($Json) {
    [pscustomobject]@{ Tickets = $tickets; Worktrees = $trees; Overlaps = $shared } | ConvertTo-Json -Depth 6
    return
  }
  'Ticket | Status | Blocked by | Frontier | Action'
  foreach ($t in $tickets) {
    $flag = if ($t.Frontier) { 'YES' } else { 'no' }
    "$($t.Ticket) | $($t.Status) | $($t.BlockedBy -join ', ') | $flag | $($t.Notices -join '; ')"
  }
  'Branch | HEAD | Ahead | Behind | Dirty | Directory | Action'
  foreach ($t in $trees) {
    "$($t.Branch) | $($t.Head) | $($t.Ahead) | $($t.Behind) | $($t.Dirty) | $($t.Directory) | $($t.Notices -join '; ')"
  }
  foreach ($item in $shared) { "重叠文件: $($item.File) [$($item.Branches -join ', ')]" }
}

function Invoke-WorkflowCleanup([switch]$Apply) {
  Write-WorkflowStatus
  $preview = Invoke-InventoryGit $repo 'worktree prune --dry-run --verbose'
  if ($preview) { $preview }
  if (!$Apply) { '仅预演，不删除任何工作树。核实过期记录后可使用 cleanup -Apply。'; return }
  # Git prune has no per-worktree selector. Refuse the entire operation if any
  # candidate still has contents, its drive is offline or its parent is missing.
  $candidates = @(Get-WorkflowTrees | Where-Object { $_.Prunable })
  if (!$candidates.Count) { '无待清理记录。'; return }
  foreach ($tree in $candidates) {
    $parent = Split-Path -Parent $tree.Directory
    if ($tree.Locked -or $tree.Detached -or
        !(Test-Path -LiteralPath $parent -PathType Container -ErrorAction Stop) -or
        (Test-Path -LiteralPath $tree.Directory -ErrorAction Stop)) {
      throw "拒绝清理，请检查 $($tree.Directory)"
    }
  }
  Invoke-InventoryGit $repo 'worktree prune --verbose'
  '已执行 Git 默认过期策略，仅清理过期元数据。'
}

