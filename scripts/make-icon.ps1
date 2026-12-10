#Requires -Version 5.1
[CmdletBinding()]
param(
    [string] $Source,
    [int] $Left = 164,
    [int] $Top = 153,
    [int] $Right = 858,
    [int] $Bottom = 870,
    [int] $Radius = 150,
    [int] $Inset = 2
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
if (-not $Source) { $Source = Join-Path $root 'assets\icon-source.png' }
$icoPath = Join-Path $root 'assets\icon.ico'
$faviconPath = Join-Path $root 'web\public\favicon.png'
$sizes = 16, 20, 24, 32, 40, 48, 64, 128, 256

function New-Canvas([int] $size) {
    $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.Clear([System.Drawing.Color]::Transparent)
    return $bitmap, $graphics
}

function New-RoundedRect([float] $x, [float] $y, [float] $width, [float] $height, [float] $radius) {
    $diameter = 2 * $radius
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc($x, $y, $diameter, $diameter, 180, 90)
    $path.AddArc($x + $width - $diameter, $y, $diameter, $diameter, 270, 90)
    $path.AddArc($x + $width - $diameter, $y + $height - $diameter, $diameter, $diameter, 0, 90)
    $path.AddArc($x, $y + $height - $diameter, $diameter, $diameter, 90, 90)
    $path.CloseFigure()
    return $path
}

function ConvertTo-Png([System.Drawing.Bitmap] $bitmap) {
    $stream = New-Object System.IO.MemoryStream
    $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
    return , $stream.ToArray()
}

function ConvertTo-Dib([System.Drawing.Bitmap] $bitmap) {
    $size = $bitmap.Width
    $rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
    $data = $bitmap.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $pixels = New-Object byte[] ($data.Stride * $size)
    [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pixels, 0, $pixels.Length)
    $stride = $data.Stride
    $bitmap.UnlockBits($data)

    $maskStride = [int]([Math]::Ceiling($size / 32.0) * 4)
    $mask = New-Object byte[] ($maskStride * $size)
    $stream = New-Object System.IO.MemoryStream
    $writer = New-Object System.IO.BinaryWriter $stream
    $writer.Write([UInt32] 40)
    $writer.Write([Int32] $size)
    $writer.Write([Int32] (2 * $size))
    $writer.Write([UInt16] 1)
    $writer.Write([UInt16] 32)
    $writer.Write([UInt32] 0)
    $writer.Write([UInt32] ($size * $size * 4 + $mask.Length))
    $writer.Write([Int32] 0)
    $writer.Write([Int32] 0)
    $writer.Write([UInt32] 0)
    $writer.Write([UInt32] 0)
    for ($row = $size - 1; $row -ge 0; $row--) {
        $writer.Write($pixels, $row * $stride, $size * 4)
        $maskRow = ($size - 1 - $row) * $maskStride
        for ($x = 0; $x -lt $size; $x++) {
            if ($pixels[$row * $stride + $x * 4 + 3] -eq 0) {
                $mask[$maskRow + [Math]::Floor($x / 8)] = $mask[$maskRow + [Math]::Floor($x / 8)] -bor (0x80 -shr ($x % 8))
            }
        }
    }
    $writer.Write($mask)
    $writer.Flush()
    return , $stream.ToArray()
}

$image = [System.Drawing.Image]::FromFile((Resolve-Path $Source))
try {
    $width = $Right - $Left + 1 - 2 * $Inset
    $height = $Bottom - $Top + 1 - 2 * $Inset
    $side = [Math]::Max($width, $height)
    $offsetX = ($side - $width) / 2
    $offsetY = ($side - $height) / 2

    $master, $graphics = New-Canvas $side
    $brush = New-Object System.Drawing.TextureBrush $image
    $brush.TranslateTransform($offsetX - $Left - $Inset, $offsetY - $Top - $Inset)
    $shape = New-RoundedRect $offsetX $offsetY $width $height ($Radius - $Inset)
    $graphics.FillPath($brush, $shape)
    $shape.Dispose(); $brush.Dispose(); $graphics.Dispose()
} finally {
    $image.Dispose()
}

$entries = foreach ($size in $sizes) {
    $bitmap, $graphics = New-Canvas $size
    $graphics.DrawImage($master, 0, 0, $size, $size)
    $graphics.Dispose()
    $bytes = if ($size -ge 256) { ConvertTo-Png $bitmap } else { ConvertTo-Dib $bitmap }
    [pscustomobject]@{ Size = $size; Bytes = $bytes }
    if ($size -eq 256) {
        New-Item -ItemType Directory -Force (Split-Path -Parent $faviconPath) | Out-Null
        $bitmap.Save($faviconPath, [System.Drawing.Imaging.ImageFormat]::Png)
    }
    $bitmap.Dispose()
}
$master.Dispose()

$file = [System.IO.File]::Create($icoPath)
$writer = New-Object System.IO.BinaryWriter $file
try {
    $writer.Write([UInt16] 0)
    $writer.Write([UInt16] 1)
    $writer.Write([UInt16] $entries.Count)
    $offset = 6 + 16 * $entries.Count
    foreach ($entry in $entries) {
        $dimension = if ($entry.Size -ge 256) { 0 } else { $entry.Size }
        $writer.Write([byte] $dimension)
        $writer.Write([byte] $dimension)
        $writer.Write([byte] 0)
        $writer.Write([byte] 0)
        $writer.Write([UInt16] 1)
        $writer.Write([UInt16] 32)
        $writer.Write([UInt32] $entry.Bytes.Length)
        $writer.Write([UInt32] $offset)
        $offset += $entry.Bytes.Length
    }
    foreach ($entry in $entries) { $writer.Write($entry.Bytes) }
} finally {
    $writer.Dispose()
}

Write-Host "Icon written: $icoPath ($($sizes -join ', ') px)"
Write-Host "Favicon written: $faviconPath"
