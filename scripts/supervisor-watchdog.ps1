# Watchdog: if the services supervisor is dead, restart its scheduled task.
# Runs every 5 minutes via Task Scheduler — mutual failure is improbable.
$alive = Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'services-supervisor' }
if (-not $alive) {
  schtasks /run /tn "NomosX-ServicesSupervisor" | Out-Null
  Add-Content 'C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt\logs\supervisor-watchdog.log' ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + ' supervisor dead — restarted')
}
