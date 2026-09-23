' 쿠팡윙스(카이브라 AI) 내장 서버를 콘솔 창 없이 :3000 에 올린다 — replay/control 과 같은 방식(2026-09-07).
' 127.0.0.1 에만 바인딩하고, tailnet 노출은 `tailscale serve :8444` 가 앞단. HKCU Run 'orca-coupang' 이 로그온 때 호출한다.
' 이미 떠 있으면 --ensure 가 0 으로 끝나므로 중복 기동되지 않는다(오케스트레이터 keepalive 와 같은 명령).
Set s = CreateObject("WScript.Shell")
s.CurrentDirectory = "C:\Users\ddolm\orca\coupangwings-ai"
s.Run """C:\Program Files\nodejs\node.exe"" scripts\serve.mjs --ensure", 0, False
