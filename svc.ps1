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
sc.exe start StudyMatePC | Out-Null
Start-Sleep 15
Show 'started'
Get-Content "$d\service.log" -Encoding utf8; Get-Content "$env:LOCALAPPDATA\StudyMate\agent.log" -Encoding utf8
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [Windows.Automation.AutomationElement]::RootElement
$ap = [int](Get-Process StudyMatePC | Where-Object SessionId -ne 0 | Select-Object -First 1).Id
$c = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ProcessIdProperty, $ap)
foreach ($w in $root.FindAll([Windows.Automation.TreeScope]::Children, $c)) { for ($i = 0; $i -lt 3; $i++) { $e = $w.FindAll([Windows.Automation.TreeScope]::Descendants, [Windows.Automation.Condition]::TrueCondition); Start-Sleep 1 }; Write-Host "WIN $($w.Current.Name) $($w.Current.BoundingRectangle)"; foreach ($x in $e) { if ($x.Current.Name) { Write-Host "  UI $($x.Current.Name)" } } }
Write-Host '=== admin'; & $t '-test.run=TestZzOpen'
Write-Host '=== limited'; runas /trustlevel:0x20000 "cmd /c `"$t -test.run=TestZzOpen > C:\Users\Public\lim.txt 2>&1 & taskkill /f /im StudyMatePC.exe >> C:\Users\Public\lim.txt 2>&1`""; Start-Sleep 6; Get-Content C:\Users\Public\lim.txt
Write-Host '=== desktop'; runas /trustlevel:0x20000 "cmd /c `"$t -test.run=TestZzDesktop > C:\Users\Public\desk.txt 2>&1`""; Start-Sleep 9; Get-Content C:\Users\Public\desk.txt
Get-Content "$env:LOCALAPPDATA\StudyMate\agent.log" -Encoding utf8
Write-Host '=== zero'; & $t '-test.run=TestZzKillZero'; Start-Sleep 40
Get-Content "$d\service.log" -Encoding utf8 | Select-Object -Last 6
(Get-Content "$d\state.json" -Raw -Encoding utf8 | ConvertFrom-Json).outbox | ForEach-Object { $_.strings.text }
Write-Host '=== stop'; sc.exe stop StudyMatePC | Out-Null; Start-Sleep 6; Show 'stopped'
$x = Start-Process "$p\StudyMatePC.exe" agent -PassThru; Start-Sleep 5; sc.exe start StudyMatePC | Out-Null; Start-Sleep 12; Show "stray $($x.Id)"
Get-Content "$d\service.log" -Encoding utf8 | Select-Object -Last 6
exit 0
