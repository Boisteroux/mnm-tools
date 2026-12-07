# Try a Claude branch locally (Windows PowerShell): checks out the newest claude/* branch
# (or the one you name), serves the site on :5601, and pulls new pushes every 30s in the
# background, so you only ever refresh the browser. Ctrl+C stops both.
#   powershell -ExecutionPolicy Bypass -File scripts\try-branch.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\try-branch.ps1 claude/some-branch
param([string]$Branch)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo
git fetch origin --prune
if (-not $Branch) {
  # newest pushed claude/* branch on GitHub
  $Branch = git for-each-ref --sort=-committerdate --count=1 --format='%(refname:lstrip=3)' refs/remotes/origin/claude/
  if (-not $Branch) { throw 'No claude/* branch on origin.' }
}
Write-Host "Using $Branch"
git checkout $Branch
git pull --ff-only
# --ff-only never merges or overwrites: if you've edited files locally, the pull just stops.
$sync = Start-Job -ArgumentList $repo, $Branch -ScriptBlock {
  param($repo, $b)
  while ($true) { Start-Sleep 30; git -C $repo pull --ff-only -q origin $b 2>$null | Out-Null }
}
try { npx serve mnmdb -l 5601 }
finally { Stop-Job $sync; Remove-Job $sync }
