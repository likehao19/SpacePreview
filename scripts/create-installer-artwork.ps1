# Regenerate the NSIS bitmaps from the existing application icon (Windows / System.Drawing).
param([string]$ScriptDirectory = $PSScriptRoot)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$assetRoot = Join-Path $ScriptDirectory '../src-tauri/installer'
[void][System.IO.Directory]::CreateDirectory($assetRoot)
$icon = [System.Drawing.Image]::FromFile((Join-Path $ScriptDirectory '../src-tauri/icons/icon.png'))
function Write-Artwork([int]$width, [int]$height, [string]$name) {
    $bitmap = [System.Drawing.Bitmap]::new($width, $height, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $graphics.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $graphics.Clear([System.Drawing.Color]::FromArgb(246, 247, 250))
    $ink = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(34, 40, 51))
    $muted = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(100, 111, 130))
    $accent = [System.Drawing.SolidBrush]::new([System.Drawing.Color]::FromArgb(53, 96, 174))
    if ($name -eq 'sidebar.bmp') {
        $graphics.FillRectangle($accent, 20, 29, 24, 3)
        $graphics.DrawImage($icon, 20, 55, 72, 72)
        $titleFont = [System.Drawing.Font]::new('Microsoft YaHei UI', 21, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $smallFont = [System.Drawing.Font]::new('Segoe UI', 13, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
        $chineseFont = [System.Drawing.Font]::new('Microsoft YaHei UI', 12, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Pixel)
        $graphics.DrawString('瞬览', $titleFont, $ink, 18, 145)
        $graphics.DrawString('SpacePreview', $smallFont, $muted, 20, 179)
        $graphics.DrawString("不必打开，`n看一眼就好。", $chineseFont, $muted, 19, 219)
        $graphics.FillRectangle($accent, 20, 283, 124, 2)
        $titleFont.Dispose(); $smallFont.Dispose(); $chineseFont.Dispose()
    } else {
        $graphics.Clear([System.Drawing.Color]::White)
        $graphics.DrawImage($icon, 101, 9, 40, 40)
        $font = [System.Drawing.Font]::new('Microsoft YaHei UI', 17, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)
        $graphics.DrawString('瞬览', $font, $ink, 42, 17)
        $font.Dispose()
    }
    $bitmap.Save((Join-Path $assetRoot $name), [System.Drawing.Imaging.ImageFormat]::Bmp)
    $ink.Dispose(); $muted.Dispose(); $accent.Dispose(); $graphics.Dispose(); $bitmap.Dispose()
}
Write-Artwork 164 314 'sidebar.bmp'
Write-Artwork 150 57 'header.bmp'
$icon.Dispose()
