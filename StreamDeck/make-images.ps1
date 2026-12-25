param([string]$SrcDir, [string]$DstDir)
# Builds the plugin's key images from the four 288x288 PNGs in the tool folder.
# Output names are ASCII (the source file names contain Chinese characters):
#   traditional-on.png / traditional-off.png / simplified-on.png / simplified-off.png  (144x144)
#   same names with @2x                                                               (288x288, original)
#   icon.png (plugin / category icon)
Add-Type -AssemblyName System.Drawing

function Save-Scaled([string]$src, [string]$dst, [int]$size) {
    $img = [System.Drawing.Image]::FromFile($src)
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.CompositingQuality = [System.Drawing.Drawing2D.CompositingQuality]::HighQuality
    $rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
    $g.DrawImage($img, $rect)
    $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose(); $img.Dispose()
}

$made = @()
Get-ChildItem -LiteralPath $SrcDir -Filter "StreamDeck_*_*.png" -File | ForEach-Object {
    $parts = $_.BaseName.Split("_")
    $glyph = [int][char]$parts[1][0]
    $state = $parts[2].ToLower()
    if ($glyph -eq 0x7E41) { $name = "traditional" } elseif ($glyph -eq 0x7B80) { $name = "simplified" } else { throw "unexpected glyph in $($_.Name)" }
    if ($state -ne "on" -and $state -ne "off") { throw "unexpected state in $($_.Name)" }
    Save-Scaled $_.FullName (Join-Path $DstDir "$name-$state.png") 144
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $DstDir "$name-$state@2x.png") -Force
    if ($name -eq "traditional" -and $state -eq "on") { Save-Scaled $_.FullName (Join-Path $DstDir "icon.png") 144 }
    $made += "$name-$state"
}

# Default icon for the "Flush DNS" key (drawn here, since it has no source image).
# The plugin never calls setImage for that key, so an icon set in the Stream Deck UI is kept.
function Save-DnsIcon([string]$dst, [int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::FromArgb(13, 17, 23))
    $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(90, 214, 222)), ([single]($size * 16 / 288))
    $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
    $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
    $ring = New-Object System.Drawing.Rectangle ([int]($size * 46 / 288)), ([int]($size * 46 / 288)), ([int]($size * 196 / 288)), ([int]($size * 196 / 288))
    $g.DrawArc($pen, $ring, 40, 280)
    $font = New-Object System.Drawing.Font "Segoe UI", ([single]($size * 84 / 288)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
    $brush = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(235, 250, 252))
    $format = New-Object System.Drawing.StringFormat
    $format.Alignment = [System.Drawing.StringAlignment]::Center
    $format.LineAlignment = [System.Drawing.StringAlignment]::Center
    $g.DrawString("DNS", $font, $brush, (New-Object System.Drawing.RectangleF 0, 0, $size, $size), $format)
    $bmp.Save($dst, [System.Drawing.Imaging.ImageFormat]::Png)
    $format.Dispose(); $brush.Dispose(); $font.Dispose(); $pen.Dispose(); $g.Dispose(); $bmp.Dispose()
}
Save-DnsIcon (Join-Path $DstDir "flush-dns@2x.png") 288
Save-DnsIcon (Join-Path $DstDir "flush-dns.png") 144
$made += "flush-dns (drawn)"

"built: " + ($made -join ", ")
Get-ChildItem -LiteralPath $DstDir -Filter "*.png" -File | ForEach-Object {
    $img = [System.Drawing.Image]::FromFile($_.FullName)
    "  {0,-26} {1}x{2}" -f $_.Name, $img.Width, $img.Height
    $img.Dispose()
}
