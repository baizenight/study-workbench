# WF-13. Each probe is local to this process. Do not run a package lifecycle here.
function Read-EnvironmentGit {
  $text = & git --no-optional-locks -c core.quotePath=false -C $repo @args
  if ($LASTEXITCODE -ne 0) { throw "Git 查询失败 ($LASTEXITCODE): git $args。检查仓库路径与访问权限。" }
  return $text
}

function Get-PrimaryState {
  $originalEncoding = [Console]::OutputEncoding
  try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $root = Read-EnvironmentGit rev-parse --show-toplevel
    $first = @(Read-EnvironmentGit worktree list --porcelain)[0]
    if ($first -notmatch '^worktree (.+)$') { throw '无法识别主工作树。' }
    $primary = $Matches[1]
    $branch = Read-EnvironmentGit rev-parse --abbrev-ref HEAD
    $gitDir = Read-EnvironmentGit rev-parse --absolute-git-dir
    $blocked = @()
    if ([IO.Path]::GetFullPath($root) -ne [IO.Path]::GetFullPath($repo) -or
        [IO.Path]::GetFullPath($root) -ne [IO.Path]::GetFullPath($primary) -or $branch -cne 'master') {
      $blocked += "必须在主工作树 $primary 的 master 执行。当前 $root ($branch)。"
    }
    foreach ($marker in 'MERGE_HEAD','rebase-merge','rebase-apply','CHERRY_PICK_HEAD','REVERT_HEAD','sequencer','BISECT_LOG') {
      if (Test-Path -LiteralPath (Join-Path $gitDir $marker)) { $blocked += "请先完成当前 Git 操作 ($marker)。" }
    }
    [pscustomobject]@{Root=$root; Primary=$primary; Branch=$branch; Blockers=$blocked}
  } finally { [Console]::OutputEncoding = $originalEncoding }
}

function Assert-PrimaryMaster {
  $state = Get-PrimaryState
  if ($state.Blockers.Count) { throw ($state.Blockers -join ' ') }
}

function Get-WorkflowTool([string]$Name) {
  $tool = Get-Command $Name -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
  $path = $tool.Source
  $version = $null
  if ($path) {
    try {
      $out = & $path --version 2>$null
      if ($LASTEXITCODE -eq 0) {
        $version = $out | Where-Object { $_ -match '^v?\d+\.\d+\.\d+([-+].*)?$' } | Select-Object -Last 1
      }
    } catch { $version = $null }
  }
  [pscustomobject]@{Path=$path; Version=$version}
}

function Get-WorkflowTools {
  $dir = Join-Path ([IO.Path]::GetTempPath()) ([IO.Path]::GetRandomFileName())
  $options = @{COREPACK_ENABLE_NETWORK='0'; COREPACK_ENABLE_AUTO_PIN='0'; NO_UPDATE_NOTIFIER='1'; NODE_DISABLE_COMPILE_CACHE='1'; npm_config_offline='true'}
  $old = @{}
  [void][IO.Directory]::CreateDirectory($dir)
  Push-Location -LiteralPath $dir
  try {
    foreach ($key in $options.Keys) {
      $old[$key] = [Environment]::GetEnvironmentVariable($key)
      [Environment]::SetEnvironmentVariable($key, $options[$key])
    }
    $node = Get-WorkflowTool 'node'
    $pnpm = Get-WorkflowTool 'pnpm'
    $errors = @()
    $warnings = @()
    if ($node.Version -notmatch '^v?(\d+)\.' -or [int]$Matches[1] -lt 22) {
      $errors += "Node $($node.Version) 不可用或低于 22。请将 Node 22.24.0 或 24 放在当前 PATH 首位。"
    } elseif ($node.Version -notmatch '^v?(22|24)\.') {
      $warnings += '当前 Node 满足 engines，但项目仅验证过 22 和 24。'
    }
    if (!$pnpm.Version) { $errors += 'pnpm 不可用。请先在本机准备好 pnpm 并确认 pnpm --version 可离线执行。' }
    [pscustomobject]@{Node=$node; Pnpm=$pnpm; Blockers=$errors; Warnings=$warnings}
  } finally {
    foreach ($key in $old.Keys) { [Environment]::SetEnvironmentVariable($key, $old[$key]) }
    Pop-Location
    # Never recursively delete anything a third-party launcher may have left.
    [IO.Directory]::Delete($dir, $false)
  }
}

function Assert-WorkflowEnvironment {
  $tools = Get-WorkflowTools
  if ($tools.Blockers.Count) { throw ($tools.Blockers -join ' ') }
}

function Write-WorkflowDoctor([switch]$Json) {
  try {
    $state = Get-PrimaryState
    $tools = Get-WorkflowTools
    $hooks = & git -C $repo config --get core.hooksPath
    if ($LASTEXITCODE -notin 0,1) { throw '无法读取 Git hooksPath。' }
    $deps = Test-Path -LiteralPath (Join-Path $repo 'node_modules') -PathType Container
    $warnings = @($tools.Warnings)
    if (!$deps) { $warnings += '未找到 node_modules。验证时请在隔离工作树准备依赖。' }
    if ($hooks -ne '.githooks') { $warnings += '请核实 core.hooksPath 及自定义钩子，预期 .githooks。' }
    if (Read-EnvironmentGit status --porcelain --untracked-files=normal) { $warnings += '有未提交修改，执行主仓库变更前请先处理。' }
    $reasons = @($state.Blockers) + @($tools.Blockers)
    $report = [ordered]@{
      Root=$state.Root; Primary=$state.Primary; Branch=$state.Branch
      Git=(Read-EnvironmentGit --version); HooksPath=$hooks; DependenciesPresent=$deps
      Node=$tools.Node; Pnpm=$tools.Pnpm; Warnings=$warnings; Blockers=$reasons
      ExitCode=[int]($reasons.Count -gt 0)
    }
  } catch {
    $report = [ordered]@{ExitCode=2; Blockers=@($_.Exception.Message); Warnings=@()}
  }
  if ($Json) { $report | ConvertTo-Json -Depth 4 }
  else {
    foreach ($field in $report.Keys) { Write-Output ("${field}: " + ($report[$field] -join ' ')) }
  }
  if ($report.ExitCode) { exit $report.ExitCode }
}
