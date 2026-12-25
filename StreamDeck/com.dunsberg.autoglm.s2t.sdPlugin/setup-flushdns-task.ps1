# Registers the scheduled task "AutoGLM-S2T-FlushDNS" for the AutoGLM-S2T Stream Deck plugin.
#
# The task runs "AutoGLM-S2T.exe --flush-dns" with administrator rights, on demand, with no visible
# window and no UAC prompt - so the Stream Deck key can flush the DNS resolver cache with one press.
# Run once per PC; needs administrator rights (the plugin starts it elevated on the first press).
#
# The executable is copied under Program Files first: a standard user cannot modify it there, so the
# elevated task can only ever run exactly this program with exactly this argument.
$ErrorActionPreference = "Stop"

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { exit 2 }

try {
    $name = "AutoGLM-S2T-FlushDNS"
    $targetDir = Join-Path $env:ProgramFiles "AutoGLM-S2T"
    $targetExe = Join-Path $targetDir "AutoGLM-S2T.exe"
    New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot "AutoGLM-S2T.exe") -Destination $targetExe -Force

    $action = New-ScheduledTaskAction -Execute $targetExe -Argument "--flush-dns"
    $user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew

    Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue
    Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings -Description "Flush the DNS resolver cache (ipconfig /flushdns) on demand, for the AutoGLM-S2T Stream Deck plugin." | Out-Null
    exit 0
}
catch {
    exit 1
}
