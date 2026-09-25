# DDOL X 윙스 — 새 코드 반영: 받기 → 빌드(서버 켠 채) → 짧은 교체 창에서 Next 빌드·서버 교체 → 켜기.
#   수동: powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1            끝나면 바탕화면 바로가기·새 화면 열기
#   자동: ... -Auto      작업 스케줄러 'DDOL X 윙스 자동 반영'이 5분마다 — origin/main 에 새 커밋이 있을 때만 반영.
#                        실패한 커밋은 다시 시도하지 않는다(새 푸시가 오면 그때 다시).
#   등록: ... -Install   위 자동 작업을 등록(이미 있으면 교체). 끄기: Unregister-ScheduledTask 'DDOL X 윙스 자동 반영'
#   🔴 관제 keepalive(serve.mjs --ensure)가 매시 3·8·13…58분에 돈다 — 서버를 끄는 교체 창은 그 직후인 4·9·14…59분에만 연다.
#      교체(서버 멈춤 → Next 빌드 약 1분 → 켜기)가 다음 keepalive 전에 끝나야 반쯤 지어진 .next 로 서버가 뜨지 않는다.
#   실패하면 이전 산출물(.next·ui/build)로 되돌려 서버를 다시 켠다 — 새 Rust 실행본은 교체가 다 끝난 뒤에만 stage 한다.
#   로그: %APPDATA%\카이브라 AI\logs\update-app.log
param([switch]$Auto, [switch]$Install)
$ErrorActionPreference = 'Continue' # 네이티브 명령(git·npm·cargo)의 stderr 가 예외가 되지 않게 — 실패는 종료 코드로 판정한다
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$taskName = 'DDOL X 윙스 자동 반영'

if ($Install) {
  $now = Get-Date
  $start = $now.Date.AddHours($now.Hour).AddMinutes($now.Minute - ($now.Minute % 5) + 4)
  if ($start -le $now) { $start = $start.AddMinutes(5) }
  $script = Join-Path $PSScriptRoot 'update-app.ps1'
  # conhost --headless: 5분마다 콘솔 창이 번쩍이지 않게 한다.
  $action = New-ScheduledTaskAction -Execute (Join-Path $env:WINDIR 'System32\conhost.exe') `
    -Argument ('--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + $script + '" -Auto') -WorkingDirectory $root
  $trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes 5)
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Settings $settings `
    -Description 'origin/main 새 커밋을 받아 빌드하고 서버를 교체한다(scripts/update-app.ps1 -Auto)' -Force -ErrorAction Stop | Out-Null
  Write-Host "등록: '$taskName' — $($start.ToString('HH:mm')) 부터 5분마다"
  return
}

$logDir = Join-Path $env:APPDATA '카이브라 AI\logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
$logFile = Join-Path $logDir 'update-app.log'
$failedFile = Join-Path $logDir 'update-app.failed'
function Log($m) {
  $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $m"
  Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8
  Write-Host $line
}
function Step($name, [scriptblock]$run) {
  Log "== $name"
  $global:LASTEXITCODE = 0
  & $run 2>&1 | ForEach-Object { Add-Content -LiteralPath $logFile -Value "   $_" -Encoding UTF8 }
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "$name 실패 (종료 코드 $LASTEXITCODE)" }
}

# 수동·자동이 겹치지 않게.
$mutex = New-Object System.Threading.Mutex($false, 'Local\DDOLX-update-app')
if (-not $mutex.WaitOne(0)) { if (-not $Auto) { Write-Host '다른 반영이 진행 중입니다.' }; exit 0 }

$branch = (git symbolic-ref --short HEAD).Trim()
if ($branch -ne 'main') { Log "멈춤 — 현재 브랜치가 main 이 아닙니다($branch)"; exit 1 }
$old = (git rev-parse HEAD).Trim()
git fetch --quiet origin main 2>&1 | Out-Null
if ($LASTEXITCODE -ne 0) { Log '멈춤 — git fetch 실패(네트워크·인증)'; exit 1 }
$remote = (git rev-parse origin/main).Trim()
if ($Auto) {
  $behind = (git rev-list --count "HEAD..origin/main").Trim()
  if ($behind -eq '0') { exit 0 } # 새 커밋 없음 — 조용히 끝(로그도 남기지 않는다)
  if ((Test-Path $failedFile) -and ((Get-Content -LiteralPath $failedFile -Raw).Trim() -eq $remote)) { exit 0 }
}

$next = Join-Path $root '.next'
$nextPrev = Join-Path $root '.next-prev'
$uiBuild = Join-Path $root 'ui\build'
$uiPrev = Join-Path $root 'ui\build-prev'
$uiNext = Join-Path $root 'ui\build-next'
$nextSwapped = $false
$uiTouched = $false
try {
  Log "반영 시작: $($old.Substring(0,7)) → $($remote.Substring(0,7))$(if ($Auto) { ' (자동)' })"
  Step '코드 받기(git merge --ff-only origin/main)' { git merge --ff-only origin/main }
  $changed = @(git diff --name-only $old HEAD)
  if ($changed -match '^package(-lock)?\.json$') { Step '패키지(루트)' { npm install --no-audit --no-fund } }
  if ($changed -match '^ui/package(-lock)?\.json$') { Step '패키지(새 화면)' { npm --prefix ui install --no-audit --no-fund } }

  # 서버를 켠 채로 지을 수 있는 것부터. ui/build 는 게이트웨이가 바로 읽으므로 ui/build-next 에 지어 두고 교체 창에서 바꿔 끼운다
  #    (켜진 채 ui/build 를 새로 지으면 교체 창까지 새 화면이 옛 Node API 응답을 받아 깨진다 — ui/svelte.config.js UI_BUILD_DIR).
  if (Test-Path $uiNext) { Remove-Item -LiteralPath $uiNext -Recurse -Force -ErrorAction Stop }
  $env:UI_BUILD_DIR = 'build-next'
  try { Step '새 화면 빌드(ui/build-next)' { npm --prefix ui run build } } finally { Remove-Item Env:UI_BUILD_DIR -ErrorAction SilentlyContinue }
  Step 'Rust 게이트웨이 빌드' { cargo build --release --manifest-path rust/server/Cargo.toml }

  while ((Get-Date).Minute % 5 -ne 4) { Start-Sleep -Seconds 10 }
  Log '교체 창 — 서버를 멈춥니다'
  Step '서버 멈춤' { node scripts/serve.mjs --stop }
  if (Test-Path $uiPrev) { Remove-Item -LiteralPath $uiPrev -Recurse -Force -ErrorAction Stop }
  if (Test-Path $uiBuild) { Rename-Item -LiteralPath $uiBuild -NewName 'build-prev' -ErrorAction Stop }
  $uiTouched = $true
  Rename-Item -LiteralPath $uiNext -NewName 'build' -ErrorAction Stop
  if (Test-Path $nextPrev) { Remove-Item -LiteralPath $nextPrev -Recurse -Force -ErrorAction Stop }
  Rename-Item -LiteralPath $next -NewName '.next-prev' -ErrorAction Stop
  $nextSwapped = $true
  New-Item -ItemType Directory $next -ErrorAction Stop | Out-Null
  if (Test-Path (Join-Path $nextPrev 'cache')) { Move-Item -LiteralPath (Join-Path $nextPrev 'cache') -Destination (Join-Path $next 'cache') -ErrorAction Stop }
  Step 'Next 빌드(standalone)' { npm run build:app }
  Step '게이트웨이 교체(stage)' { node scripts/serve.mjs --stage }
  Step '서버 켜기' { node scripts/serve.mjs --ensure }
  $nextSwapped = $false
  $uiTouched = $false
  Remove-Item -LiteralPath $nextPrev, $uiPrev -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path $failedFile) { Remove-Item -LiteralPath $failedFile -Force }
  Log "반영 끝: $((git rev-parse --short HEAD).Trim())"
} catch {
  Log "멈춤 — $($_.Exception.Message)"
  if ($Auto) { Set-Content -LiteralPath $failedFile -Value $remote }
  if ($nextSwapped) {
    Log '되돌림: 이전 .next 로 복구'
    node scripts/serve.mjs --stop 2>&1 | Out-Null
    if (Test-Path (Join-Path $next 'cache')) { Move-Item -LiteralPath (Join-Path $next 'cache') -Destination (Join-Path $nextPrev 'cache') -Force }
    Remove-Item -LiteralPath $next -Recurse -Force
    Rename-Item -LiteralPath $nextPrev -NewName '.next'
  }
  if ($uiTouched -and (Test-Path $uiPrev)) {
    Log '되돌림: 이전 ui/build 로 복구'
    Remove-Item -LiteralPath $uiBuild -Recurse -Force -ErrorAction SilentlyContinue
    Rename-Item -LiteralPath $uiPrev -NewName 'build'
  }
  if (Test-Path $uiNext) { Remove-Item -LiteralPath $uiNext -Recurse -Force -ErrorAction SilentlyContinue }
  node scripts/serve.mjs --ensure 2>&1 | ForEach-Object { Add-Content -LiteralPath $logFile -Value "   $_" -Encoding UTF8 }
  Log "이전 버전으로 서버 켬(종료 코드 $LASTEXITCODE) — 코드는 $((git rev-parse --short HEAD).Trim()) 에 있으나 실행 중인 것은 이전 빌드"
  exit 1
}

if (-not $Auto) {
  Step '바탕화면 바로가기' { & (Join-Path $PSScriptRoot 'desktop-shortcut.ps1') }
  Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + (Join-Path $PSScriptRoot 'open-app.vbs') + '"')
  Write-Host "끝 — 바탕화면 'DDOL X 윙스' 로 엽니다." -ForegroundColor Green
}
