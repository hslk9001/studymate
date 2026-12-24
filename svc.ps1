$ErrorActionPreference = 'Continue'
$d = "$env:ProgramData\StudyMate"; $p = "$env:ProgramFiles\StudyMate"
New-Item -ItemType Directory -Force $d, $p | Out-Null
Copy-Item StudyMatePC.exe $p
[IO.File]::WriteAllText("$d\config.json", (Get-Content ../config.json -Raw))
[IO.File]::WriteAllText("$d\state.json", (Get-Content ../state.json -Raw))
sc.exe create StudyMatePC binPath= "`"$p\StudyMatePC.exe`" service" start= demand | Out-Null
New-ItemProperty -Path HKLM:\SYSTEM\CurrentControlSet\Services\StudyMatePC -Name Environment -PropertyType MultiString -Value @('FIRESTORE_EMULATOR_URL=http://127.0.0.1:9') | Out-Null
$t = "$PWD\svc.test.exe"
& $t '-test.run=TestZzGrant'
[IO.File]::WriteAllText("$d\zz", "limited")
sc.exe start StudyMatePC | Out-Null; Start-Sleep 12
Write-Host '=== keys'; & $t '-test.run=TestZzKeys'
Write-Host '=== keys after renderer kill'; Get-CimInstance Win32_Process -Filter "name='msedgewebview2.exe'" | Where-Object CommandLine -match 'type=renderer' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 1; & $t '-test.run=TestZzKeys'
Get-Content "$d\service.log" -Encoding utf8 | Where-Object { $_ -notmatch 'ZZ (owner|dacl|limited)' }
exit 0
