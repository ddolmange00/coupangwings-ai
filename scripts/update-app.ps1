# DDOL X 윙스 — PC 에 새 화면 반영 한 번에: 받기 → 빌드 → 서버 교체 → 바탕화면 바로가기 → 새 화면 열기.
#   실행: powershell -ExecutionPolicy Bypass -File scripts\update-app.ps1
#   🔴 관제 keepalive(serve.mjs --ensure)가 매시 3·8·13…58분에 돈다 — 그 분을 피해 실행하십시오(rust/README.md 배포 절차).
#   실패하면 그 단계에서 멈추고 무엇이 실패했는지 말한다(서버는 멈춘 채일 수 있다 — 마지막 줄 안내대로 다시 켠다).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($name, [scriptblock]$run) {
  Write-Host ""
  Write-Host "== $name" -ForegroundColor Cyan
  $global:LASTEXITCODE = 0
  & $run
  if ($LASTEXITCODE -and $LASTEXITCODE -ne 0) { throw "$name 실패 (종료 코드 $LASTEXITCODE)" }
}

try {
  Step '코드 받기(git pull)' { git pull --ff-only }
  Step '패키지(루트)' { npm install --no-audit --no-fund }
  Step '패키지(새 화면)' { npm --prefix ui install --no-audit --no-fund }
  Step '새 화면 빌드(ui/build)' { npm --prefix ui run build }
  Step '서버 멈춤' { node scripts/serve.mjs --stop }
  Step 'Next 빌드(standalone)' { npm run build:app }
  Step 'Rust 게이트웨이 빌드' { cargo build --release --manifest-path rust/server/Cargo.toml }
  Step '게이트웨이 교체(stage)' { node scripts/serve.mjs --stage }
  Step '서버 켜기' { node scripts/serve.mjs --ensure }
  Step '바탕화면 바로가기' { & (Join-Path $PSScriptRoot 'desktop-shortcut.ps1') }
  Step '새 화면 열기' { Start-Process -FilePath (Join-Path $env:WINDIR 'System32\wscript.exe') -ArgumentList ('"' + (Join-Path $PSScriptRoot 'open-app.vbs') + '"') }
  Write-Host ""
  Write-Host "끝 — 바탕화면 'DDOL X 윙스' 로 엽니다. 옛 화면 주소는 새 화면으로 넘어갑니다." -ForegroundColor Green
} catch {
  Write-Host ""
  Write-Host "멈춤 — $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "서버가 꺼져 있으면: node scripts/serve.mjs --ensure  ·  상태: node scripts/serve.mjs --status"
  exit 1
}
