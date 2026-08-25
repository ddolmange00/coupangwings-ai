$ErrorActionPreference = "Stop"

$projectRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$venvDir = Join-Path $projectRoot ".crawler-venv"
$venvPython = Join-Path $venvDir "Scripts\python.exe"
$requirements = Join-Path $projectRoot "incoming_crawlers\requirements.txt"
$runner = Join-Path $projectRoot "incoming_crawlers\runner.py"
$outputDir = Join-Path $projectRoot "crawler-dist"
$workDir = Join-Path $projectRoot ".crawler-build"

if (-not (Test-Path -LiteralPath $venvPython)) {
  $pythonCommand = (Get-Command python -ErrorAction Stop).Source
  & $pythonCommand -m venv $venvDir
}

& $venvPython -m pip install --disable-pip-version-check -r $requirements
if ($LASTEXITCODE -ne 0) { throw "수집기 Python 의존성 설치에 실패했습니다." }

& $venvPython -m PyInstaller `
  --noconfirm `
  --clean `
  --onefile `
  --name kaibra-crawler `
  --distpath $outputDir `
  --workpath $workDir `
  --specpath $workDir `
  --paths (Join-Path $projectRoot "incoming_crawlers") `
  --collect-all fake_useragent `
  --collect-all selenium `
  --exclude-module tkinter `
  $runner
if ($LASTEXITCODE -ne 0) { throw "수집기 실행 파일 빌드에 실패했습니다." }

$exe = Join-Path $outputDir "kaibra-crawler.exe"
if (-not (Test-Path -LiteralPath $exe)) { throw "수집기 실행 파일이 생성되지 않았습니다: $exe" }
Write-Host "Crawler runtime prepared: $exe"
