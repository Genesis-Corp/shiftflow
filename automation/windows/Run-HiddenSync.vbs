Option Explicit
' Wait for the sync so Task Scheduler receives its exit code.
Dim shell, files, script, engine, command, code
If WScript.Arguments.Count <> 2 Then WScript.Quit 1
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
script = files.BuildPath(files.GetParentFolderName(WScript.ScriptFullName), "Run-HumanforceSync.ps1")
engine = files.BuildPath(shell.ExpandEnvironmentStrings("%SystemRoot%"), "System32")
engine = files.BuildPath(engine, "WindowsPowerShell")
engine = files.BuildPath(engine, "v1.0")
engine = files.BuildPath(engine, "powershell.exe")
Function Quote(value)
  If InStr(value, Chr(34)) > 0 Then WScript.Quit 1
  Quote = Chr(34) & value & Chr(34)
End Function
command = Quote(engine) & " -NoProfile -NonInteractive -WindowStyle Hidden -File " & Quote(script) & " -StateDirectory " & Quote(WScript.Arguments(0)) & " -NodePath " & Quote(WScript.Arguments(1)) & " -Scheduled"
code = shell.Run(command, 0, True)
WScript.Quit code