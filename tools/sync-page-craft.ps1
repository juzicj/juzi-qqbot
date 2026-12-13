param(
  [switch]$Commit,
  [switch]$Push
)

$ErrorActionPreference = 'Stop'

$src = Join-Path $env:USERPROFILE '.agents\skills\page-craft'
$repo = Split-Path $PSScriptRoot -Parent
$dst = Join-Path $repo 'skills\page-craft'

if (-not (Test-Path $src)) { throw "skill source not found: $src" }

# copy file by file, skip build output and dependency folders
$n = 0
Get-ChildItem $src -Recurse -File | Where-Object {
  $_.FullName -notmatch '\\(node_modules|dist)\\'
} | ForEach-Object {
  $rel = $_.FullName.Substring($src.Length + 1)
  $target = Join-Path $dst $rel
  $dir = Split-Path $target -Parent
  if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
  Copy-Item $_.FullName $target -Force
  $n++
}

# drop mirror files that no longer exist in the source (mirror must stay exact)
$keep = @{}
Get-ChildItem $src -Recurse -File | Where-Object {
  $_.FullName -notmatch '\\(node_modules|dist)\\'
} | ForEach-Object { $keep[$_.FullName.Substring($src.Length + 1)] = $true }
$removed = 0
if (Test-Path $dst) {
  Get-ChildItem $dst -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($dst.Length + 1)
    if (-not $keep.ContainsKey($rel)) {
      Remove-Item $_.FullName -Force
      $removed++
    }
  }
}
Write-Host "synced $n files, removed $removed stale files -> $dst"

if ($Commit -or $Push) {
  Push-Location $repo
  try {
    $branch = (git branch --show-current).Trim()
    if (-not $branch) { $branch = 'linux-migration-2026-12-10' }
    git add skills/page-craft
    $staged = (git diff --cached --name-only | Measure-Object).Count
    if ($staged -gt 0) {
      git commit -q -m 'docs(skill): sync page-craft skill into repo'
      Write-Host 'committed'
    } else {
      Write-Host 'nothing to commit'
    }
    if ($Push) {
      git push origin $branch
      Write-Host "pushed to origin/$branch"
    }
  } finally { Pop-Location }
}