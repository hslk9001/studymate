$ErrorActionPreference = 'Continue'
$d = "$env:ProgramData\StudyMate"; $p = "$env:ProgramFiles\StudyMate"
New-Item -ItemType Directory -Force $d, $p | Out-Null
Copy-Item StudyMatePC.exe $p
[IO.File]::WriteAllText("$d\config.json", (Get-Content ../config.json -Raw))
[IO.File]::WriteAllText("$d\state.json", (Get-Content ../state.json -Raw))
sc.exe create StudyMatePC binPath= "`"$p\StudyMatePC.exe`" service" start= demand
New-ItemProperty -Path HKLM:\SYSTEM\CurrentControlSet\Services\StudyMatePC -Name Environment -PropertyType MultiString -Value @('FIRESTORE_EMULATOR_URL=http://127.0.0.1:9') | Out-Null
function Show($t) { Write-Host "=== $t"; Get-Process StudyMatePC, msedgewebview2 -ErrorAction SilentlyContinue | Format-Table Id, SessionId, ProcessName, StartTime | Out-String | Write-Host }
foreach ($v in 'nosa', 'nothread', 'both', 'nosa limited high', 'nosa limited', 'limited', 'limited nothread') {
  [IO.File]::WriteAllText("$d\zz", $v)
  Remove-Item "$d\service.log" -ErrorAction SilentlyContinue
  sc.exe start StudyMatePC | Out-Null
  Start-Sleep 9
  Show $v
  Get-Content "$d\service.log" -Encoding utf8
  sc.exe stop StudyMatePC | Out-Null
  Start-Sleep 3
  Get-Process StudyMatePC, msedgewebview2 -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep 1
}
Get-Content "$env:LOCALAPPDATA\StudyMate\agent.log" -Encoding utf8
exit 0
