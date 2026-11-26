#Requires -Version 5.1
[CmdletBinding()]
param(
    [string] $Name = 'PR Reviewer',
    [string] $Destination = [Environment]::GetFolderPath('Desktop'),
    [switch] $AtLogon
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$startScript = Join-Path $PSScriptRoot 'start.ps1'
$linkPath = Join-Path $Destination "$Name.lnk"

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($linkPath)
$shortcut.TargetPath = (Get-Command powershell.exe).Source
$shortcut.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startScript`""
$shortcut.WorkingDirectory = $root
$shortcut.Description = 'Open the pull request dashboard, starting it if needed'
$shortcut.IconLocation = "$((Get-Command powershell.exe).Source),0"
$shortcut.Save()

Write-Host "Shortcut created: $linkPath"

if ($AtLogon) {
    $taskName = "$Name background"
    $action = New-ScheduledTaskAction -Execute (Get-Command powershell.exe).Source `
        -Argument "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$startScript`" -NoBrowser" `
        -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtLogOn
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
        -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)

    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
        -Settings $settings -Force | Out-Null

    Write-Host "Scheduled task created: $taskName"
}
