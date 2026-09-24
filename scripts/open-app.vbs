' DDOL X Wings - open the new screen (/v2) in an app window.
' 1) node scripts\serve.mjs --ensure : start the Rust gateway(:3000) + Next(:3001) if not running (hidden, waits until ready)
' 2) open http://127.0.0.1:3000/v2/ in an Edge/Chrome app window (no tabs/address bar). Falls back to the default browser.
' Desktop shortcut "DDOL X ..." points here (scripts\desktop-shortcut.ps1 makes it). ASCII only: VBScript reads files as ANSI.
Option Explicit
Dim sh, fso, root, node, rc, url, browsers, b, opened
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
root = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = root

node = sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe"
If Not fso.FileExists(node) Then node = "node"
rc = sh.Run("""" & node & """ scripts\serve.mjs --ensure", 0, True)
If rc <> 0 Then
  MsgBox "DDOL X Wings server did not start (serve.mjs --ensure exit " & rc & ")." & vbCrLf & _
         "Run in a terminal:  node scripts\serve.mjs --ensure" & vbCrLf & _
         "Logs: %APPDATA%\...\logs\*-serve.log", vbExclamation, "DDOL X Wings"
  WScript.Quit rc
End If

url = "http://127.0.0.1:3000/v2/"
browsers = Array( _
  sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe", _
  sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe", _
  sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe", _
  sh.ExpandEnvironmentStrings("%LocalAppData%") & "\Google\Chrome\Application\chrome.exe")
opened = False
For Each b In browsers
  If Not opened And fso.FileExists(b) Then
    sh.Run """" & b & """ --app=" & url, 1, False
    opened = True
  End If
Next
If Not opened Then sh.Run url, 1, False
