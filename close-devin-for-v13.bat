@echo off
rem Close Devin so the v13 RAM gate opens; log the evidence for post-run audit.
timeout /t 3 /nobreak >nul
taskkill /IM Devin.exe >nul 2>&1
timeout /t 8 /nobreak >nul
taskkill /IM Devin.exe /F >nul 2>&1
timeout /t 5 /nobreak >nul
powershell -NoProfile -Command "$f=[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB,2); Add-Content 'C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt\logs\close-evidence.log' ((Get-Date -Format 'HH:mm:ss') + ' devin closed — free RAM: ' + $f + ' GB')"
