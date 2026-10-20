# DDOL X 윙스 — 새 코드 반영: 받기 → 빌드(서버 켠 채) → 짧은 교체 창에서 Next 빌드·서버 교체 → 켜기.
#   수동: powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1            끝나면 바탕화면 바로가기·새 화면 열기
#   자동: ... -Auto      작업 스케줄러 'DDOL X 윙스 자동 반영'이 5분마다 — origin/main 에 새 커밋이 있거나,
#                        받아 둔 코드(HEAD)가 아직 실행 중인 빌드가 아닐 때(이 PC 에서 커밋·푸시했거나 지난번에 미뤘을 때) 반영.
#                        실행 중인 빌드의 커밋은 logs\update-app.deployed 에 적는다. 실패한 커밋은 다시 시도하지 않는다(새 커밋이 오면 그때 다시).
#   등록: ... -Install   위 자동 작업을 등록(이미 있으면 교체). 끄기: Unregister-ScheduledTask 'DDOL X 윙스 자동 반영'
#   🔴 관제 keepalive(serve.mjs --ensure)가 매시 3·8·13…58분에 돈다 — 서버를 끄는 교체 창은 그 직후인 4·9·14…59분에 연다.
#      교체 중(서버 멈춤 → Next 빌드 1~4분 → 켜기)에는 logs\update-app.swap 표지를 둔다 — --ensure 는 표지가 있으면 켜지 않는다
#      (반쯤 지어진 .next 로 뜨지 않게. 2026-09-28 교체 중 Next 빌드 3분 20초로 다음 keepalive 와 겹쳤다). 켜기 직전·되돌림에서 지운다.
#   🔴 서버 안에서 도는 작업(키워드 수집·매일 소싱·판매 적재·키워드 조회·대조 — GET :3001/api/v2/status)이 있으면 교체를 미룬다.
#      교체 창에 서버를 멈추면 그 작업이 끊기고, 18:00 수집과 빌드가 겹치면 메모리가 모자라 빌드가 죽는다(2026-09-26 두 번).
#      자동은 코드를 받기 전에 확인해 조용히 다음 5분으로, 수동은 끝날 때까지 기다린다(최대 4시간). 교체 창 직전에 한 번 더 본다.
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
  # 🔴 실행 시간 제한 6시간 — 아래 대기 상한($WAIT_MAX_MINUTES 240분) + 빌드(화면 11~23분·Rust·Next)보다 길어야 한다.
  #    예전 30분 제한은 2026-10-14 화면 빌드가 길어지자 반영을 교체 단계에서 두 번 끊었다(conhost 가 죽어 Win32 0xE9 '멈춤', 표지만 남음).
  #    서버를 멈춘 뒤 Next 빌드 중에 끊기면 운영 서버가 꺼진 채 남는다(CP-43).
  # 🔴 우선순위 4(보통) — 예약 작업 기본값 7(보통 아래 · 디스크·메모리 우선순위도 낮음)이면 PC 가 바쁠 때 빌드가 굶는다.
  #    2026-10-14 같은 화면 빌드가 세션에서 직접 돌리면 10초, 예약 작업에서는 11분·23분·80분 넘게 멈춤(매일 소싱·Ollama 와 겹침).
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 6) -Priority 4 `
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
$deployedFile = Join-Path $logDir 'update-app.deployed'
$deferFile = Join-Path $logDir 'update-app.deferred'
$swapFile = Join-Path $logDir 'update-app.swap' # 교체 중 표지 — scripts/serve.mjs SWAP_LOCK 과 같은 경로
$WAIT_MAX_MINUTES = 240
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

# 서버 안에서 지금 도는 작업 — 없으면 빈 배열. 서버에 연결 자체가 안 되면(꺼짐·응답 없음) 끊길 작업도 없다.
# 응답은 왔는데 오류면 모른다 — 모르는 채로 서버를 멈추지 않는다(던진다).
function Get-BusyJobs {
  try {
    # Windows PowerShell 5.1 의 Invoke-RestMethod 는 charset 없는 응답을 Latin-1 로 읽어 한글이 깨진다 — 바이트를 UTF-8 로 직접 푼다
    $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:3001/api/v2/status' -UseBasicParsing -TimeoutSec 15 -ErrorAction Stop
    $r = [System.Text.Encoding]::UTF8.GetString($resp.RawContentStream.ToArray()) | ConvertFrom-Json
  } catch {
    if ($null -eq $_.Exception.Response) { return @() }
    throw "상태 확인 실패(/api/v2/status) — $($_.Exception.Message)"
  }
  if (-not $r.ok) { throw "상태 확인 실패(/api/v2/status) — $($r.reason)" }
  return @($r.jobs | Where-Object { $_.running } | ForEach-Object {
    "$($_.label)$(if ($_.phase) { " · $($_.phase)" })$(if ($_.total) { " $($_.done)/$($_.total)" })"
  })
}

# 도는 작업이 끝날 때까지 1분 간격으로 기다린다(로그는 30분에 한 번). 상한을 넘으면 DEFER — 실패가 아니라 다음에 다시 한다.
function Wait-Idle([string]$why) {
  $deadline = (Get-Date).AddMinutes($WAIT_MAX_MINUTES)
  $lastLog = [datetime]::MinValue
  while ($true) {
    $busy = @(Get-BusyJobs)
    if ($busy.Count -eq 0) { return }
    if ((Get-Date) -ge $deadline) { throw "DEFER: $WAIT_MAX_MINUTES분 기다려도 끝나지 않음 — $($busy -join ', ')" }
    if (((Get-Date) - $lastLog).TotalMinutes -ge 30) { Log "$why — 도는 작업이 끝날 때까지 미룹니다: $($busy -join ', ')"; $lastLog = Get-Date }
    Start-Sleep -Seconds 60
  }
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
$behind = (git rev-list --count "HEAD..origin/main").Trim()
# 반영할 커밋 — origin 이 앞서 있으면 그것, 아니면 받아 둔 HEAD
$target = if ($behind -ne '0') { $remote } else { $old }
$deployed = if (Test-Path $deployedFile) { (Get-Content -LiteralPath $deployedFile -Raw).Trim() } else { '' }
if ($Auto) {
  if ($behind -eq '0' -and $deployed -eq $old) { exit 0 } # 새 커밋 없고 실행 중인 빌드도 HEAD — 조용히 끝(로그도 남기지 않는다)
  if ((Test-Path $failedFile) -and ((Get-Content -LiteralPath $failedFile -Raw).Trim() -eq $target)) { exit 0 }
  # 도는 작업이 있으면 코드를 받기 전에 조용히 다음 5분으로 — 빌드 메모리도 아낀다. 미룸 로그는 한 시간에 한 번.
  try { $busy = @(Get-BusyJobs) } catch { Log "미룸 — $($_.Exception.Message)"; exit 0 }
  if ($busy.Count -gt 0) {
    $quiet = (Test-Path $deferFile) -and (((Get-Date) - (Get-Item -LiteralPath $deferFile).LastWriteTime).TotalMinutes -lt 60)
    if (-not $quiet) { Log "미룸 — 반영할 $($target.Substring(0,7)) · 도는 작업: $($busy -join ', ')"; Set-Content -LiteralPath $deferFile -Value $target }
    exit 0
  }
}

# 🔴 빌드는 이 작업 트리 그대로 짓는다 — 커밋 안 된 변경(다른 세션·에이전트가 고치는 중인 코드)이 있으면 그것까지 운영에 올라간다.
#    2026-10-10 push 직후 자동 반영이 에이전트 4개의 미완성 작업 트리를 지어 올렸다(초안 마진 빈칸 290/500). 깨끗해질 때까지 미룬다.
$dirty = @(git status --porcelain -- app lib ui rust scripts electron defaults instrumentation.ts next.config.ts package.json package-lock.json 2>$null)
if ($dirty.Count -gt 0) {
  $quiet = $Auto -and (Test-Path $deferFile) -and (((Get-Date) - (Get-Item -LiteralPath $deferFile).LastWriteTime).TotalMinutes -lt 60)
  if (-not $quiet) {
    Log "미룸 — 작업 트리에 커밋 안 된 변경 $($dirty.Count)개(예: $(($dirty | Select-Object -First 3) -join ' | ')) — 커밋하거나 정리한 뒤 반영합니다"
    if ($Auto) { Set-Content -LiteralPath $deferFile -Value $target }
  }
  if (-not $Auto) { Write-Host '작업 트리에 커밋 안 된 변경이 있어 반영하지 않습니다(로그 참조).' }
  exit 0
}

$next = Join-Path $root '.next'
$nextPrev = Join-Path $root '.next-prev'
$uiBuild = Join-Path $root 'ui\build'
$uiPrev = Join-Path $root 'ui\build-prev'
$uiNext = Join-Path $root 'ui\build-next'
$nextSwapped = $false
$uiTouched = $false
try {
  Log "반영 시작: $(if ($deployed) { $deployed.Substring(0,7) } else { '기록 없음' }) → $($target.Substring(0,7))$(if ($Auto) { ' (자동)' })"
  Step '코드 받기(git merge --ff-only origin/main)' { git merge --ff-only origin/main }
  $changed = @(git diff --name-only $old HEAD)
  if ($changed -match '^package(-lock)?\.json$') { Step '패키지(루트)' { npm install --no-audit --no-fund } }
  if ($changed -match '^ui/package(-lock)?\.json$') { Step '패키지(새 화면)' { npm --prefix ui install --no-audit --no-fund } }
  # 빌드도 메모리를 많이 쓴다 — 수동 실행은 도는 작업(18:00 수집 등)이 끝난 뒤에 짓는다(자동은 위에서 이미 확인)
  if (-not $Auto) { Wait-Idle '빌드 전' }

  # 서버를 켠 채로 지을 수 있는 것부터. ui/build 는 게이트웨이가 바로 읽으므로 ui/build-next 에 지어 두고 교체 창에서 바꿔 끼운다
  #    (켜진 채 ui/build 를 새로 지으면 교체 창까지 새 화면이 옛 Node API 응답을 받아 깨진다 — ui/svelte.config.js UI_BUILD_DIR).
  if (Test-Path $uiNext) { Remove-Item -LiteralPath $uiNext -Recurse -Force -ErrorAction Stop }
  $env:UI_BUILD_DIR = 'build-next'
  try { Step '새 화면 빌드(ui/build-next)' { npm --prefix ui run build } } finally { Remove-Item Env:UI_BUILD_DIR -ErrorAction SilentlyContinue }
  Step 'Rust 게이트웨이 빌드' { cargo build --release --manifest-path rust/server/Cargo.toml }

  # 교체 창(…4·9분) — 그때 도는 작업이 있으면 끝날 때까지 다음 창으로 미룬다(서버를 멈추면 끊긴다)
  $windowDeadline = (Get-Date).AddMinutes($WAIT_MAX_MINUTES)
  $lastLog = [datetime]::MinValue
  while ($true) {
    while ((Get-Date).Minute % 5 -ne 4) { Start-Sleep -Seconds 10 }
    $busy = @(Get-BusyJobs)
    if ($busy.Count -eq 0) { break }
    if ((Get-Date) -ge $windowDeadline) { throw "DEFER: 교체 창을 $WAIT_MAX_MINUTES분 기다려도 작업이 끝나지 않음 — $($busy -join ', ')" }
    if (((Get-Date) - $lastLog).TotalMinutes -ge 30) { Log "교체 창 — 도는 작업이 있어 다음 창으로 미룹니다: $($busy -join ', ')"; $lastLog = Get-Date }
    Start-Sleep -Seconds 60
  }
  Log '교체 창 — 서버를 멈춥니다'
  Set-Content -LiteralPath $swapFile -Value $target
  Step '서버 멈춤' { node scripts/serve.mjs --stop }
  if (Test-Path $uiPrev) { Remove-Item -LiteralPath $uiPrev -Recurse -Force -ErrorAction Stop }
  if (Test-Path $uiBuild) { Rename-Item -LiteralPath $uiBuild -NewName 'build-prev' -ErrorAction Stop }
  $uiTouched = $true
  Rename-Item -LiteralPath $uiNext -NewName 'build' -ErrorAction Stop
  if (Test-Path $nextPrev) { Remove-Item -LiteralPath $nextPrev -Recurse -Force -ErrorAction Stop }
  # 🔴 .next 이름 바꾸기 '액세스 거부' — 2026-10-20 세 번 연속 실패의 원인은 서버가 띄운 opencli 데몬이 작업 폴더(.next\standalone)를 물려받아 남아 있던 것.
  #    잠깐 잡힌 경우(멈춘 직후)를 위해 기다리며 다시 시도한다.
  #    최대 90초 기다리며 다시 시도하고, 끝내 안 되면 .next 를 쓰는 프로세스를 로그에 남긴다(누가 잡았는지 다음에 바로 보이게).
  $renamed = $false
  for ($i = 1; $i -le 18 -and -not $renamed; $i++) {
    try { Rename-Item -LiteralPath $next -NewName '.next-prev' -ErrorAction Stop; $renamed = $true }
    catch {
      if ($i -eq 18) {
        $holders = @(Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match [regex]::Escape($next) } | ForEach-Object { "$($_.Name)#$($_.ProcessId)" })
        throw "$($_.Exception.Message) (90초 재시도 실패 · .next 를 쓰는 프로세스: $(if ($holders.Count) { $holders -join ', ' } else { '명령줄로는 없음' }) — 서버가 띄운 도우미가 작업 폴더를 .next\standalone 에 둔 채 남아 있을 수 있다(2026-10-20 opencli 데몬이 그랬다))"
      }
      Start-Sleep -Seconds 5
    }
  }
  if ($i -gt 2) { Log "  .next 이름 바꾸기 — $($i - 1)번째에 됨" }
  $nextSwapped = $true
  New-Item -ItemType Directory $next -ErrorAction Stop | Out-Null
  if (Test-Path (Join-Path $nextPrev 'cache')) { Move-Item -LiteralPath (Join-Path $nextPrev 'cache') -Destination (Join-Path $next 'cache') -ErrorAction Stop }
  Step 'Next 빌드(standalone)' { npm run build:app }
  Step '게이트웨이 교체(stage)' { node scripts/serve.mjs --stage }
  Remove-Item -LiteralPath $swapFile -Force -ErrorAction Stop
  Step '서버 켜기' { node scripts/serve.mjs --ensure }
  $nextSwapped = $false
  $uiTouched = $false
  Remove-Item -LiteralPath $nextPrev, $uiPrev -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path $failedFile) { Remove-Item -LiteralPath $failedFile -Force }
  if (Test-Path $deferFile) { Remove-Item -LiteralPath $deferFile -Force }
  Set-Content -LiteralPath $deployedFile -Value (git rev-parse HEAD).Trim()
  Log "반영 끝: $((git rev-parse --short HEAD).Trim())"
} catch {
  $msg = $_.Exception.Message
  if ($msg.StartsWith('DEFER:')) {
    # 미룸 — 실패가 아니다. 서버는 멈추지 않았고(교체 창 전) 지어 둔 새 화면만 치운다. 자동은 다음 5분에 다시(deployed ≠ HEAD).
    Log "미룸 — $($msg.Substring(6).Trim())"
    if (Test-Path $uiNext) { Remove-Item -LiteralPath $uiNext -Recurse -Force -ErrorAction SilentlyContinue }
    exit 0
  }
  Log "멈춤 — $msg"
  if ($Auto) { Set-Content -LiteralPath $failedFile -Value $target }
  # 되돌린 뒤 켜야 하므로 교체 중 표지를 먼저 지운다(남겨 두면 아래 --ensure 가 켜지 않는다)
  if (Test-Path $swapFile) { Remove-Item -LiteralPath $swapFile -Force -ErrorAction SilentlyContinue }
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
