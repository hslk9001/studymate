Copy-Item 'C:\Program Files\Google\Chrome\Application\chrome.exe' 'C:\Users\Public\hwp.exe'
& "$PWD\svc.test.exe" '-test.run=TestZzOrig|OriginalName|Planted'
exit 0
