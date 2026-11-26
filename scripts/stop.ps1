#Requires -Version 5.1
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$port = 4319
$configPath = Join-Path $root 'config.json'
if (Test-Path $configPath) {
    try {
        $config = Get-Content $configPath -Raw | ConvertFrom-Json
        if ($config.PSObject.Properties.Name -contains 'port' -and $config.port) { $port = [int] $config.port }
    } catch { }
}

try {
    Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/quit" -Method Post -UseBasicParsing -TimeoutSec 5 | Out-Null
    Start-Sleep -Milliseconds 800
} catch { }

$connection = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
if ($connection) {
    Stop-Process -Id $connection.OwningProcess -Force -ErrorAction SilentlyContinue
    Write-Host "pr-reviewer stopped."
} else {
    Write-Host "pr-reviewer was not running."
}
