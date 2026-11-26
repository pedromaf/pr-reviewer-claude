#Requires -Version 5.1
[CmdletBinding()]
param(
    [switch] $NoBrowser
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Get-Port {
    $configPath = Join-Path $root 'config.json'
    if (Test-Path $configPath) {
        try {
            $config = Get-Content $configPath -Raw | ConvertFrom-Json
            if ($config.PSObject.Properties.Name -contains 'port' -and $config.port) {
                return [int] $config.port
            }
        } catch {
            Write-Warning "config.json could not be read, falling back to the default port."
        }
    }
    return 4319
}

function Test-Health([int] $Port) {
    try {
        $response = Invoke-WebRequest -Uri "http://127.0.0.1:$Port/api/health" -UseBasicParsing -TimeoutSec 2
        return $response.StatusCode -eq 200
    } catch {
        return $false
    }
}

function Wait-Health([int] $Port, [int] $Seconds) {
    for ($i = 0; $i -lt $Seconds * 2; $i++) {
        if (Test-Health -Port $Port) { return $true }
        Start-Sleep -Milliseconds 500
    }
    return $false
}

$port = Get-Port
$url = "http://127.0.0.1:$port/"

if (-not (Test-Health -Port $port)) {
    if (-not (Test-Path (Join-Path $root 'node_modules'))) {
        Write-Host 'Installing dependencies...'
        & npm install --silent
    }

    if (-not (Test-Path (Join-Path $root 'dist\web\index.html'))) {
        Write-Host 'Building the interface...'
        & npm run build --silent
    }

    $logDirectory = Join-Path $env:LOCALAPPDATA 'pr-reviewer'
    New-Item -ItemType Directory -Force -Path $logDirectory | Out-Null
    $log = Join-Path $logDirectory 'server.log'

    Start-Process -FilePath 'node' `
        -ArgumentList 'src/server/main.ts' `
        -WorkingDirectory $root `
        -WindowStyle Hidden `
        -RedirectStandardOutput $log `
        -RedirectStandardError (Join-Path $logDirectory 'server.err.log')

    if (-not (Wait-Health -Port $port -Seconds 60)) {
        $message = "pr-reviewer did not answer on port $port. See $log"
        Write-Error $message
        Add-Type -AssemblyName PresentationFramework
        [System.Windows.MessageBox]::Show($message, 'pr-reviewer') | Out-Null
        exit 1
    }
}

if (-not $NoBrowser) {
    Start-Process $url
}
