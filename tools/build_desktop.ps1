param(
  [switch]$SkipInstall
)

$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot ".."))
Set-Location $projectRoot

if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw "npm is required to build the desktop package. Install Node.js 20 or newer first."
}
if (-not $SkipInstall) {
  npm install
}
npm run dist
$releaseDir = Join-Path $projectRoot "release"
$artifacts = Get-ChildItem -Path $releaseDir -File | Where-Object { $_.Extension -in ".exe", ".zip" }
if (-not $artifacts) { throw "No Windows artifacts were produced in $releaseDir" }
$hashLines = $artifacts | Sort-Object Name | ForEach-Object {
  $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLowerInvariant()
  "$hash  $($_.Name)"
}
Set-Content -LiteralPath (Join-Path $releaseDir "SHA256SUMS.txt") -Value $hashLines -Encoding utf8NoBOM
Write-Host "Desktop packages and SHA256SUMS.txt are in $releaseDir"
