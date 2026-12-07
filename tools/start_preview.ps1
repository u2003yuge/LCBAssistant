$ErrorActionPreference = "Stop"
$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot ".."))
Set-Location $projectRoot
Write-Host "LCB Assistant preview stays running at http://127.0.0.1:4173/"
python tools/preview_server.py
