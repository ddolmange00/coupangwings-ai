# DDOL X 윙스 — 바탕화면 바로가기 정리(2026-09-24 대표님 "기존꺼 없애고 이거만 남겨").
#   ① 바탕화면(내 것 + 공용)에서 이 앱을 가리키는 옛 바로가기(.lnk·.url)를 지운다 — 지우는 것마다 이름을 찍는다.
#      판정: 이름·대상·인수에 DDOL X · 카이브라 · 쿠팡윙스 · coupangwings · 127.0.0.1:3000 · localhost:3000 · :8444 가 들어 있으면.
#   ② "DDOL X 윙스" 바로가기 하나를 만든다 → scripts\open-app.vbs (서버 확인·기동 → 새 화면 /v2 를 앱 창으로).
#   -WhatIf 로 돌리면 지울 목록만 보여 주고 아무것도 바꾸지 않는다.
#   실행: powershell -ExecutionPolicy Bypass -File scripts\desktop-shortcut.ps1 [-WhatIf]
param([switch]$WhatIf)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root 'scripts\open-app.vbs'
if (-not (Test-Path $launcher)) { throw "실행 파일이 없습니다 — $launcher (git pull 을 먼저 하십시오)" }

$shell = New-Object -ComObject WScript.Shell
$pattern = 'DDOL X|카이브라|쿠팡윙스|coupangwings|127\.0\.0\.1:3000|localhost:3000|:8444'
$desktops = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('CommonDesktopDirectory')) |
  Where-Object { $_ -and (Test-Path $_) } | Select-Object -Unique

$removed = 0
foreach ($d in $desktops) {
  foreach ($f in Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Extension -in '.lnk', '.url' }) {
    if ($f.Extension -eq '.lnk') {
      $l = $shell.CreateShortcut($f.FullName)
      $text = "$($f.BaseName) $($l.TargetPath) $($l.Arguments)"
    } else {
      $text = "$($f.BaseName) " + (Get-Content -LiteralPath $f.FullName -Raw)
    }
    if ($text -notmatch $pattern) { continue }
    if ($WhatIf) { Write-Host "지울 예정: $($f.FullName)"; continue }
    try {
      Remove-Item -LiteralPath $f.FullName -Force
      Write-Host "지움: $($f.FullName)"
      $removed++
    } catch {
      Write-Warning "못 지움(공용 바탕화면은 관리자 권한 필요): $($f.FullName) — $($_.Exception.Message)"
    }
  }
}
if ($WhatIf) { Write-Host "(-WhatIf — 아무것도 바꾸지 않았습니다)"; return }

$desk = [Environment]::GetFolderPath('Desktop')
$lnk = $shell.CreateShortcut((Join-Path $desk 'DDOL X 윙스.lnk'))
$lnk.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$lnk.Arguments = '"' + $launcher + '"'
$lnk.WorkingDirectory = $root
$ico = Join-Path $root 'app\favicon.ico'
if (Test-Path $ico) { $lnk.IconLocation = $ico }
$lnk.Description = 'DDOL X 윙스 — 새 화면(/v2)'
$lnk.Save()
Write-Host "만듦: $(Join-Path $desk 'DDOL X 윙스.lnk') (옛 바로가기 $removed 개 지움)"
