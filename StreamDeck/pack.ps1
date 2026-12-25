# Packs the plugin into AutoGLM-S2T.streamDeckPlugin.
#
# Stream Deck expects the zip to contain the whole "com.dunsberg.autoglm.s2t.sdPlugin" folder at its root
# (a zip with manifest.json loose at the root is rejected with "No manifest.json found in package").
# Entries are written one by one with explicit "/" separators: Windows PowerShell 5.1 writes "\" inside
# zip entry names when it is asked to include a base directory, which unzip tools do not accept.
# Only the files Stream Deck needs go in; the C# source stays in the .sdPlugin folder.
#
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File pack.ps1
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$name = "com.dunsberg.autoglm.s2t.sdPlugin"
$plugin = Join-Path $here $name
$out = Join-Path (Split-Path -Parent $here) "AutoGLM-S2T.streamDeckPlugin"

$files = @((Get-Item -LiteralPath (Join-Path $plugin "manifest.json")), (Get-Item -LiteralPath (Join-Path $plugin "AutoGLM-S2T.exe")), (Get-Item -LiteralPath (Join-Path $plugin "setup-flushdns-task.ps1")))
$files += @(Get-ChildItem -LiteralPath $plugin -Filter "*.png" -File)

$tmp = $out + ".tmp"
if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force }
$zip = [System.IO.Compression.ZipFile]::Open($tmp, [System.IO.Compression.ZipArchiveMode]::Create)
try {
    foreach ($f in $files) {
        $entry = $zip.CreateEntry("$name/" + $f.Name, [System.IO.Compression.CompressionLevel]::Optimal)
        $src = $f.OpenRead()
        $dst = $entry.Open()
        try { $src.CopyTo($dst) } finally { $dst.Dispose(); $src.Dispose() }
    }
}
finally { $zip.Dispose() }

# verify before it can be installed
$zip = [System.IO.Compression.ZipFile]::OpenRead($tmp)
$ok = $true
try {
    foreach ($e in $zip.Entries) {
        $bad = ""
        if ($e.FullName -match "\\") { $bad = "  <-- BACKSLASH IN ENTRY NAME"; $ok = $false }
        if (-not $e.FullName.StartsWith("$name/")) { $bad += "  <-- OUTSIDE THE PLUGIN FOLDER"; $ok = $false }
        "  {0,7}  {1}{2}" -f $e.Length, $e.FullName, $bad
    }
    $manifest = @($zip.Entries | Where-Object { $_.FullName -eq "$name/manifest.json" })
    $exe = @($zip.Entries | Where-Object { $_.FullName -eq "$name/AutoGLM-S2T.exe" })
    "manifest.json at the plugin folder root: " + ($manifest.Count -eq 1)
    "AutoGLM-S2T.exe present: " + ($exe.Count -eq 1)
    if ($manifest.Count -ne 1 -or $exe.Count -ne 1) { $ok = $false }
}
finally { $zip.Dispose() }
if (-not $ok) { Remove-Item -LiteralPath $tmp -Force; throw "package layout is wrong - the previous file was left untouched" }

Move-Item -LiteralPath $tmp -Destination $out -Force
"packed: $out (" + (Get-Item -LiteralPath $out).Length + " bytes)"
