function ConvertTo-WorkflowScope([string]$Text) {
  $value = $Text.TrimStart([char]0xfeff) -replace '\r\n?', [char]10
  $value = [regex]::Replace($value, '(?m)^\*\*Status:\*\*[ \t]*[^\n]*(?:\n|$)', '')
  $value = [regex]::Replace($value, '(?ms)^## Comments[ \t]*(?:\n|$).*$', '')
  $value = [regex]::Replace($value, '(?m)^([ \t]*- )\[[ xX]\]', '$1[ ]')
  return $value.TrimEnd()
}
function Get-WorkflowTextHash([string]$Text) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-', '').ToLowerInvariant() }
  finally { $sha.Dispose() }
}
function Get-WorkflowSpecHash([string]$Path) {
  Get-WorkflowTextHash (ConvertTo-WorkflowScope ([IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)))
}
function Get-WorkflowEvidenceHash([string]$Path) {
  if ([string]::IsNullOrWhiteSpace($Path)) { throw 'Evidence path is required.' }
  $resolved = if ([IO.Path]::IsPathRooted($Path)) { $Path } else { Join-Path $repo $Path }
  if (!(Test-Path -LiteralPath $resolved -PathType Leaf)) { throw "Evidence file not found: $Path" }
  $text = [IO.File]::ReadAllText($resolved, [Text.Encoding]::UTF8) -replace '\r\n?', [char]10
  foreach ($axis in 'Spec','Standards') {
    if ($text -notmatch "(?im)^[ \t]*(?:[-*][ \t]+)?$axis[ \t:]+PASS[ \t]*$") {
      throw 'Evidence must contain explicit Spec PASS and Standards PASS conclusions from the reviewer.'
    }
  }
  return Get-WorkflowTextHash $text
}
function Get-WorkflowSkipExpiry([string]$Text) {
  if ($Text -notmatch '(?:Z|\+00:00)$') { throw 'Exception expiry must be an explicit UTC timestamp.' }
  $expiry = [DateTimeOffset]::MinValue
  if (![DateTimeOffset]::TryParse($Text, [Globalization.CultureInfo]::InvariantCulture,
      [Globalization.DateTimeStyles]::None, [ref]$expiry)) { throw 'Invalid UTC exception expiry.' }
  if ($expiry -le [DateTimeOffset]::UtcNow) { throw 'Verification exception has expired.' }
  return $expiry
}
function Get-WorkflowApproval([string]$Path) {
  $text = [IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)
  $found = [regex]::Matches($text, '(?m)^<!-- workflow-approval: (\{.*\}) -->[ \t]*\r?$')
  if ($found.Count -ne 1) { throw 'Exactly one workflow approval record is required.' }
  try { $r = ConvertFrom-WorkflowJson $found[0].Groups[1].Value }
  catch { throw 'Invalid workflow approval JSON.' }
  if ($r.Version -ne 1 -or $r.Decision -cne 'approved' -or
      $r.ReviewedHead -cnotmatch '^[0-9a-f]{40,64}$' -or $r.ReviewedBase -cnotmatch '^[0-9a-f]{40,64}$' -or
      [string]::IsNullOrWhiteSpace($r.Reviewer) -or [string]::IsNullOrWhiteSpace($r.Evidence) -or
      $r.SpecHash -cnotmatch '^[0-9a-f]{64}$' -or $r.EvidenceHash -cnotmatch '^[0-9a-f]{64}$' -or
      $r.SpecDecision -cne 'PASS' -or $r.StandardsDecision -cne 'PASS') {
    throw 'Workflow approval record is incomplete or invalid.'
  }
  return $r
}
function Assert-WorkflowTicketOnlyChanges([string]$Base, [string]$Master) {
  if ($Base -ceq $Master) { return }
  $encoding = [Console]::OutputEncoding
  try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $changed = @(Read-EnvironmentGit -c core.quotepath=false diff --no-renames --name-only $Base $Master)
    foreach ($path in $changed) {
      if (!$path) { continue }
      if ($path -notmatch '^\.scratch/v1-foundation/issues/[0-9]{2}[a-z]?-[^/]+\.md$') {
        throw "Master changed after review. Revalidate: $path"
      }
      $before = (Read-EnvironmentGit show "$($Base):$path") -join [char]10
      $after = (Read-EnvironmentGit show "$($Master):$path") -join [char]10
      if ((ConvertTo-WorkflowScope $before) -cne (ConvertTo-WorkflowScope $after)) {
        throw "Ticket acceptance changed after review: $path"
      }
    }
  } finally { [Console]::OutputEncoding = $encoding }
}
function Invoke-WorkflowApproval([string]$num, [string]$ReviewedHead, [string]$ReviewedBase,
    [string]$Reviewer, [string]$Evidence, [string]$Reason = '', [string]$ApprovedBy = '',
    [string]$FollowUp = '', [string]$ExpiresUtc = '') {
  Assert-PrimaryMaster
  Assert-CleanTree $repo
  $t = Resolve-Ticket $num
  if ((Get-TicketStatus $t.File) -ne 'in-review') { throw 'approve requires Status=in-review.' }
  if ([string]::IsNullOrWhiteSpace($Reviewer)) { throw 'Reviewer is required.' }
  if ($ReviewedHead -cnotmatch '^[0-9a-f]{40,64}$' -or $ReviewedBase -cnotmatch '^[0-9a-f]{40,64}$') { throw 'Use full reviewed Git object IDs.' }
  Assert-BlockedDone $t.File
  Assert-CleanTree $t.Dir
  if ((Read-EnvironmentGit -C $t.Dir rev-parse --abbrev-ref HEAD) -cne $t.Branch) { throw 'Reviewed worktree is on another branch.' }
  $head = (Read-EnvironmentGit rev-parse --verify "$($t.Branch)^{commit}").Trim()
  $base = (Read-EnvironmentGit rev-parse --verify 'master^{commit}').Trim()
  if ($ReviewedHead -cne $head) { throw 'Reviewed SHA does not match current branch.' }
  & git -C $repo merge-base --is-ancestor $ReviewedBase $base 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'Reviewed base is not an ancestor of current master.' }
  Assert-WorkflowTicketOnlyChanges $ReviewedBase $base
  $ancestor = (Read-EnvironmentGit merge-base $base $head).Trim()
  Assert-WorkflowTicketOnlyChanges $ancestor $base
  $evidenceHash = Get-WorkflowEvidenceHash $Evidence
  $skipReason = $null; $skipApprover = $null; $skipFollowUp = $null; $skipExpiry = $null
  if ($Reason -or $ApprovedBy -or $FollowUp -or $ExpiresUtc) {
    foreach ($inputValue in @($Reason, $ApprovedBy, $FollowUp, $ExpiresUtc)) {
      if ([string]::IsNullOrWhiteSpace($inputValue)) { throw 'Exception requires reason, approver, follow-up and UTC expiry.' }
    }
    $expiry = Get-WorkflowSkipExpiry $ExpiresUtc
    if ($expiry -gt [DateTimeOffset]::UtcNow.AddDays(7)) { throw 'Exception may last at most seven days.' }
    $skipReason = $Reason; $skipApprover = $ApprovedBy; $skipFollowUp = $FollowUp; $skipExpiry = $expiry.ToString('o')
  }
  $text = [IO.File]::ReadAllText($t.File, [Text.Encoding]::UTF8)
  $active = [regex]::Matches($text, '(?m)^<!-- workflow-approval: (\{.*\}) -->[ \t]*\r?$')
  if ($active.Count -gt 1) { throw 'Multiple active approval records require PM inspection.' }
  $round = 1 + [regex]::Matches($text, '(?m)^<!-- workflow-approval(?:-history)?:').Count
  $r = [ordered]@{
    Version = 1; Round = $round; Decision = 'approved'; Ticket = $t.Number
    ReviewedHead = $head; ReviewedBase = $ReviewedBase; Reviewer = $Reviewer
    Evidence = $Evidence; EvidenceHash = $evidenceHash
    SpecDecision = 'PASS'; StandardsDecision = 'PASS'
    SkipReason = $skipReason; SkipApprovedBy = $skipApprover; SkipFollowUp = $skipFollowUp; SkipExpiresUtc = $skipExpiry
    SpecHash = (Get-WorkflowSpecHash $t.File); ApprovedAtUtc = [DateTime]::UtcNow.ToString('o')
  }
  $text = [regex]::Replace($text, '(?m)^<!-- workflow-approval:', '<!-- workflow-approval-history:')
  $text = [regex]::Replace($text, '(?m)^(\*\*Status:\*\*[ \t]*)in-review[ \t]*(\r?)$', '$1ready-to-merge$2')
  $text = $text.TrimEnd() + [Environment]::NewLine + [Environment]::NewLine +
    '<!-- workflow-approval: ' + ($r | ConvertTo-Json -Compress) + ' -->' + [Environment]::NewLine
  [IO.File]::WriteAllText($t.File, $text, (New-Object Text.UTF8Encoding($false)))
  & git -C $repo add -- $t.File
  if ($LASTEXITCODE -ne 0) { throw 'Approval was not staged. Inspect ticket before retrying.' }
  & git -C $repo commit -m "docs: approve ticket $($t.Number)" -- $t.File
  if ($LASTEXITCODE -ne 0) { throw 'Approval was not committed. Inspect ticket before retrying.' }
}
function Assert-WorkflowApproval($TicketInfo) {
  $r = Get-WorkflowApproval $TicketInfo.File
  $head = (Read-EnvironmentGit rev-parse --verify "$($TicketInfo.Branch)^{commit}").Trim()
  if ($r.Ticket -cne $TicketInfo.Number -or $r.ReviewedHead -cne $head) { throw 'Branch HEAD differs from Reviewed-HEAD. Resubmit and review.' }
  if ($r.SpecHash -cne (Get-WorkflowSpecHash $TicketInfo.File)) { throw 'Ticket scope changed after review.' }
  if ((Get-WorkflowEvidenceHash $r.Evidence) -cne $r.EvidenceHash) { throw 'Reviewed evidence changed after approval.' }
  $master = (Read-EnvironmentGit rev-parse master).Trim()
  & git -C $repo merge-base --is-ancestor $r.ReviewedBase $master 2>$null
  if ($LASTEXITCODE -ne 0) { throw 'Reviewed master is not an ancestor of current master.' }
  Assert-WorkflowTicketOnlyChanges $r.ReviewedBase $master
  if ($r.SkipReason) {
    if ([string]::IsNullOrWhiteSpace($r.SkipApprovedBy) -or [string]::IsNullOrWhiteSpace($r.SkipFollowUp)) { throw 'Exception record is incomplete.' }
    [void](Get-WorkflowSkipExpiry $r.SkipExpiresUtc)
  }
  return $r
}


function ConvertFrom-WorkflowJson([string]$text) {
  if ((Get-Command ConvertFrom-Json).Parameters.ContainsKey('DateKind')) {
    return ConvertFrom-Json -InputObject $text -DateKind String
  }
  return ConvertFrom-Json -InputObject $text
}
