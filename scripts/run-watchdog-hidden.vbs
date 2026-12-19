' Dedicated invisible launcher for the supervisor watchdog — no argument
' parsing pitfalls: the full command is embedded. Task: NomosX-SupervisorWatchdog.
Dim shell
Set shell = CreateObject("Wscript.Shell")
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""C:\Users\DELL\Desktop\NomosX-master\nx-withdraw-wt\scripts\supervisor-watchdog.ps1""", 0, False
