' Launch a command with no console window. Usage: wscript run-hidden.vbs "<command>"
Dim shell, cmd
Set shell = CreateObject("Wscript.Shell")
cmd = WScript.Arguments(0)
shell.Run cmd, 0, False
