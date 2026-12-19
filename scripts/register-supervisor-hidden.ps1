# Re-register the supervisor fully hidden (no console anywhere in its tree).
# Must run elevated. The watchdog task is unaffected (same task name).
$action = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument 'C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt\scripts\run-hidden.vbs "C:\Program Files\nodejs\node.exe C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt\scripts\services-supervisor.cjs"'
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit (New-TimeSpan -Hours 0)
Register-ScheduledTask -TaskName 'NomosX-ServicesSupervisor' -Action $action -Trigger $trigger -Settings $settings -Force
Write-Output 'task re-registered hidden'
