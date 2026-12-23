$ErrorActionPreference = 'Continue'
$d = "$env:ProgramData\StudyMate"; $p = "$env:ProgramFiles\StudyMate"
New-Item -ItemType Directory -Force $d, $p | Out-Null
Copy-Item StudyMatePC.exe $p
[IO.File]::WriteAllText("$d\config.json", (Get-Content ../config.json -Raw))
[IO.File]::WriteAllText("$d\state.json", (Get-Content ../state.json -Raw))
sc.exe create StudyMatePC binPath= "`"$p\StudyMatePC.exe`" service" start= demand
New-ItemProperty -Path HKLM:\SYSTEM\CurrentControlSet\Services\StudyMatePC -Name Environment -PropertyType MultiString -Value @('FIRESTORE_EMULATOR_URL=http://127.0.0.1:9') | Out-Null
function Show($t) { Write-Host "=== $t"; Get-Process StudyMatePC, msedgewebview2 -ErrorAction SilentlyContinue | Format-Table Id, SessionId, ProcessName, StartTime | Out-String | Write-Host }
$t = "$PWD\svc.test.exe"
& $t '-test.run=TestZzGrant'
[IO.File]::WriteAllText("$d\zz", "limited")
function Log($n) { Get-Content "$d\service.log" -Encoding utf8 | Select-Object -Last $n | Where-Object { $_ -notmatch 'ZZ (owner|dacl|limited)' }; Get-Content "$env:LOCALAPPDATA\StudyMate\agent.log" -Encoding utf8 -ErrorAction SilentlyContinue | Select-Object -Last 5 }
function UI {
  $ap = [int](Get-Process StudyMatePC | Where-Object SessionId -ne 0 | Select-Object -First 1).Id
  $c = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $ap)
  foreach ($w in [Windows.Automation.AutomationElement]::RootElement.FindAll([Windows.Automation.TreeScope]::Children, $c)) { for ($i = 0; $i -lt 3; $i++) { $e = $w.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition); Start-Sleep 1 }; Write-Host "UI $($w.Current.Name) $($w.Current.BoundingRectangle) 글 $($e.Count)개" }
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
New-Item -ItemType Directory -Force C:\Users\Public\plant | Out-Null
Copy-Item C:\Windows\System32\version.dll C:\Users\Public\plant\WebView2Loader.dll
$old = [Environment]::GetEnvironmentVariable('Path', 'User')
[Environment]::SetEnvironmentVariable('Path', "C:\Users\Public\plant;$old", 'User')
sc.exe start StudyMatePC | Out-Null; Start-Sleep 15
Write-Host '=== planted dll'; Get-Process StudyMatePC | ForEach-Object { $_.Modules } | Where-Object FileName -match 'plant|WebView' | ForEach-Object FileName
UI
Write-Host "EnableLUA $((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA)"
function Lim($n, $c) { Write-Host "=== $n"; $env:ZZCMD = $c; & $t '-test.run=TestZzLim' 2>$null }
Lim 'who' 'whoami /groups | findstr /i "Label Administrators"'
Log 8
Lim 'hide' "$t -test.run=TestZzHide"
Lim 'kill webview' 'taskkill /f /im msedgewebview2.exe'
Lim 'kill agent' 'taskkill /f /im StudyMatePC.exe'
Start-Process notepad; runas /trustlevel:0x20000 'charmap'; Start-Sleep 5
Write-Host '=== windows'; & $t '-test.run=TestZzWindows'
Write-Host '=== second agent'; $x = Start-Process "$p\StudyMatePC.exe" agent -PassThru; Start-Sleep 8; & $t '-test.run=TestZzHide'
UI
Show 'end'; Log 8
(Get-Content "$d\state.json" -Raw -Encoding utf8 | ConvertFrom-Json).outbox | ForEach-Object { $_.strings.text }
exit 0
