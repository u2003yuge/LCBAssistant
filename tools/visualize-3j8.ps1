param(
  [string]$InputImage = "",
  [string]$OutputDir = "..\outputs"
)
$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force $OutputDir | Out-Null
$sampleDir = Join-Path ".." (([char]0x793a).ToString() + ([char]0x4f8b).ToString())
if ([string]::IsNullOrWhiteSpace($InputImage)) { $InputImage = Join-Path $sampleDir "3j_8.png" }
$Json = Join-Path $OutputDir "3j8-recognition.json"
node tools/visualize-recognition-3j8.mjs $InputImage $Json
desktop/bin/.build/venv/Scripts/python.exe tools/render-recognition-visualizations.py $Json $OutputDir
desktop/bin/.build/venv/Scripts/python.exe tools/render-orb-node-color-pairs.py $Json $OutputDir
