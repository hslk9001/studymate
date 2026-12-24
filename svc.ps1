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
Write-Host '=== cover'; & $t '-test.run=TestCover|TestOriginal'
Write-Host '=== desk'; & $t '-test.run=TestZzDesk$'
sc.exe stop StudyMatePC | Out-Null; Start-Sleep 6; Get-Process StudyMatePC -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process 'ms-settings:about'; Start-Sleep 8
Write-Host '=== store'; & $t '-test.run=TestZzStore'
Get-Content "$d\service.log" -Encoding utf8 | Where-Object { $_ -notmatch 'ZZ (owner|dacl|limited)' }
exit 0
