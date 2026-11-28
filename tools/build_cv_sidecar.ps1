$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $PSScriptRoot
$sourceScript = Join-Path $projectRoot "recognition\native\opencv_orb_matcher.py"
$ocrScript = Join-Path $projectRoot "recognition\native\paddleocr_recognizer.py"
$requirements = Join-Path $projectRoot "recognition\native\requirements.txt"
$outputDir = Join-Path $projectRoot "desktop\bin"
$buildRoot = Join-Path $outputDir ".build"
$venvDir = Join-Path $buildRoot "venv"
$python = Join-Path $venvDir "Scripts\python.exe"
$providedPython = $env:LCB_CV_PYTHON

if (-not (Test-Path -LiteralPath $sourceScript)) { throw "OpenCV matcher source is missing: $sourceScript" }
New-Item -ItemType Directory -Force -Path $outputDir, $buildRoot | Out-Null
if ($providedPython) {
  if (-not (Test-Path -LiteralPath $providedPython)) { throw "LCB_CV_PYTHON does not exist: $providedPython" }
  $python = $providedPython
  & $python -c "import cv2, PyInstaller" | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "LCB_CV_PYTHON must provide both cv2 and PyInstaller." }
  Write-Host "Using supplied OpenCV build environment."
} else {
  if (-not (Test-Path -LiteralPath $python)) { py -3 -m venv $venvDir }
  & $python -m pip install --disable-pip-version-check -r $requirements
  if ($LASTEXITCODE -ne 0) { throw "Unable to install OpenCV build requirements. Set LCB_CV_PYTHON to a Python environment containing cv2 and PyInstaller to build offline." }
}
& $python -m PyInstaller --noconfirm --clean --onefile --name lcb-orb-matcher --distpath $outputDir --workpath (Join-Path $buildRoot "work") --specpath (Join-Path $buildRoot "spec") $sourceScript
& $python -m PyInstaller --noconfirm --clean --onedir --name lcb-paddleocr-recognizer --distpath $outputDir --workpath (Join-Path $buildRoot "ocr-work") --specpath (Join-Path $buildRoot "ocr-spec") $ocrScript

$binary = Join-Path $outputDir "lcb-orb-matcher.exe"
if (-not (Test-Path -LiteralPath $binary)) { throw "OpenCV sidecar build did not produce $binary" }
'{"imageDataUrl":"invalid","templates":[],"candidates":[]}' | & $binary | ConvertFrom-Json | Out-Null
Write-Host "Built and verified $binary"
$ocrBinary = Join-Path $outputDir "lcb-paddleocr-recognizer\lcb-paddleocr-recognizer.exe"
if (-not (Test-Path -LiteralPath $ocrBinary)) { throw "PaddleOCR sidecar build did not produce $ocrBinary" }
# Some developer PATHs contain an older Anaconda VC runtime. PyInstaller may
# resolve that copy before System32, while ONNX Runtime 1.29 requires a newer
# runtime. Normalize the bundled runtime before attempting the real smoke test.
$ocrInternal = Join-Path (Split-Path -Parent $ocrBinary) "_internal"
foreach ($runtimeName in @("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll", "ucrtbase.dll")) {
  $systemRuntime = Join-Path $env:SystemRoot "System32\$runtimeName"
  if (Test-Path -LiteralPath $systemRuntime) {
    Copy-Item -LiteralPath $systemRuntime -Destination (Join-Path $ocrInternal $runtimeName) -Force
  }
}
$smokeImage = $env:LCB_CV_SMOKE_IMAGE
if (-not $smokeImage) {
  $smokeImage = Get-ChildItem -LiteralPath (Split-Path -Parent $projectRoot) -Directory |
    ForEach-Object { Join-Path $_.FullName "3j_8.png" } |
    Where-Object { Test-Path -LiteralPath $_ } |
    Select-Object -First 1
}
if ((Test-Path -LiteralPath $smokeImage) -and $env:LCB_SKIP_REAL_CV_SMOKE -ne "1") {
  & $python (Join-Path $projectRoot "tools\verify_paddleocr_sidecar.py") $ocrBinary $smokeImage
  if ($LASTEXITCODE -ne 0) { throw "PaddleOCR sidecar failed the real-image recognition smoke test." }
} else {
  '{"imageDataUrl":"invalid","regions":[]}' | & $ocrBinary | ConvertFrom-Json | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "PaddleOCR sidecar failed to start (onnxruntime DLL load or packaging error)." }
  Write-Warning "Real OCR smoke image is unavailable or explicitly skipped; only startup was verified."
}
Write-Host "Built and verified $ocrBinary"
