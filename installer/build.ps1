#Requires -Version 5.1
[CmdletBinding()]
param(
    [string] $NodeVersion = '24.13.1',
    [string] $Iscc
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$installer = $PSScriptRoot
$root = Split-Path -Parent $installer
$work = Join-Path $installer 'build'
$cache = Join-Path $work 'cache'
$stage = Join-Path $work 'stage'
$out = Join-Path $installer 'out'
$serverPackages = 'hono', '@hono/node-server'

function Invoke-Checked([scriptblock] $Block, [string] $What) {
    & $Block
    if ($LASTEXITCODE -ne 0) { throw "$What failed with exit code $LASTEXITCODE" }
}

function Get-Cached([string] $Url, [string] $Name) {
    $target = Join-Path $cache $Name
    if (-not (Test-Path $target)) {
        Write-Host "Downloading $Url"
        Invoke-WebRequest -Uri $Url -OutFile "$target.part" -UseBasicParsing -Headers @{ 'User-Agent' = 'pr-reviewer-build' }
        Move-Item "$target.part" $target
    }
    return $target
}

function Assert-Sha256([string] $File, [string] $Expected) {
    $actual = (Get-FileHash $File -Algorithm SHA256).Hash
    if ($actual -ne $Expected.ToUpperInvariant()) {
        Remove-Item $File
        throw "Checksum mismatch for $File"
    }
}

function Expand-Entries([string] $Zip, [string] $Destination, [scriptblock] $Select) {
    $archive = [System.IO.Compression.ZipFile]::OpenRead($Zip)
    try {
        foreach ($entry in $archive.Entries) {
            if ($entry.Name -eq '') { continue }
            $relative = & $Select $entry.FullName
            if (-not $relative) { continue }
            $target = Join-Path $Destination $relative
            New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target, $true)
        }
    } finally {
        $archive.Dispose()
    }
}

function Write-Utf8([string] $Path, [string] $Text) {
    [System.IO.File]::WriteAllText($Path, $Text, (New-Object System.Text.UTF8Encoding $false))
}

if (-not $Iscc) {
    $Iscc = Get-ChildItem "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe" -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
}
if (-not $Iscc) { throw 'Inno Setup 6 was not found. Install it with: winget install JRSoftware.InnoSetup' }

$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
Write-Host "Building PR Reviewer $version"

New-Item -ItemType Directory -Force $cache, $out | Out-Null
if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null

Push-Location $root
try { Invoke-Checked { npm run -s build } 'Web build' } finally { Pop-Location }

$app = Join-Path $stage 'app'
New-Item -ItemType Directory -Force (Join-Path $app 'dist') | Out-Null
Copy-Item (Join-Path $root 'src') $app -Recurse
Copy-Item (Join-Path $root 'dist\web') (Join-Path $app 'dist') -Recurse

$manifestScript = @'
const [lockPath, version, ...names] = process.argv.slice(2);
const lock = JSON.parse(require("fs").readFileSync(lockPath, "utf8"));
const dependencies = Object.fromEntries(names.map((name) => [name, lock.packages["node_modules/" + name].version]));
process.stdout.write(JSON.stringify({ name: "pr-reviewer", version, private: true, type: "module", dependencies }, null, 2));
'@
$manifestFile = Join-Path $work 'manifest.cjs'
Write-Utf8 $manifestFile $manifestScript
$manifest = node $manifestFile (Join-Path $root 'package-lock.json') $version @serverPackages
if ($LASTEXITCODE -ne 0) { throw 'Reading the lockfile failed' }
Write-Utf8 (Join-Path $app 'package.json') ($manifest -join "`n")
Push-Location $app
try { Invoke-Checked { npm install --omit=dev --no-audit --no-fund --no-package-lock --silent } 'Server dependencies' } finally { Pop-Location }

$nodeName = "node-v$NodeVersion-win-x64"
$sums = Get-Cached "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" "node-v$NodeVersion-SHASUMS256.txt"
$nodeZip = Get-Cached "https://nodejs.org/dist/v$NodeVersion/$nodeName.zip" "$nodeName.zip"
$nodeSum = (Select-String -Path $sums -Pattern "^([0-9a-f]{64})\s+$([regex]::Escape("$nodeName.zip"))$").Matches[0].Groups[1].Value
Assert-Sha256 $nodeZip $nodeSum
Expand-Entries $nodeZip (Join-Path $stage 'runtime\node') {
    param($path)
    if ($path -in "$nodeName/node.exe", "$nodeName/LICENSE") { return $path.Substring($nodeName.Length + 1) }
}

$release = Invoke-RestMethod -Uri 'https://api.github.com/repos/git-for-windows/git/releases/latest' -Headers @{ 'User-Agent' = 'pr-reviewer-build' }
$asset = $release.assets | Where-Object { $_.name -match '^MinGit-[\d.]+(\.windows\.\d+)?-64-bit\.zip$' } | Select-Object -First 1
if (-not $asset) { throw "No MinGit 64-bit archive in Git for Windows $($release.tag_name)" }
$gitZip = Get-Cached $asset.browser_download_url $asset.name
if ($asset.digest -match '^sha256:([0-9a-f]{64})$') { Assert-Sha256 $gitZip $Matches[1] } else { throw "Git for Windows did not publish a checksum for $($asset.name)" }
Expand-Entries $gitZip (Join-Path $stage 'runtime\git') { param($path) $path }

Invoke-Checked { dotnet publish (Join-Path $installer 'launcher\Launcher.csproj') -c Release -o $stage -nologo -v q "-p:Version=$version" } 'Launcher build'
Get-ChildItem $stage -Filter *.pdb | Remove-Item

Invoke-Checked {
    & $Iscc /Q "/DAppVersion=$version" "/DStageDir=$stage" "/DOutputDir=$out" "/DIconFile=$(Join-Path $root 'assets\icon.ico')" (Join-Path $installer 'setup.iss')
} 'Inno Setup'

$setup = Join-Path $out "PR-Reviewer-Setup-$version.exe"
Write-Host "Installer: $setup ($([math]::Round((Get-Item $setup).Length / 1MB, 1)) MB)"
