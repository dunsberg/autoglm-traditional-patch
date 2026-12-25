# Rebuilds the Stream Deck plugin from source: compiles plugin.cs and regenerates the key images
# from the four StreamDeck_*_ON/OFF.png files in the tool folder.
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File build.ps1
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tool = Split-Path -Parent $here
$plugin = Join-Path $here "com.dunsberg.autoglm.s2t.sdPlugin"
$csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path -LiteralPath $csc)) { throw "C# compiler not found: $csc" }

$exe = Join-Path $plugin "AutoGLM-S2T.exe"
if (Test-Path -LiteralPath $exe) { Remove-Item -LiteralPath $exe -Force }
& $csc /nologo /target:winexe /optimize+ ("/out:" + $exe) /r:System.Web.Extensions.dll (Join-Path $plugin "plugin.cs")
if ($LASTEXITCODE -ne 0) { throw "compile failed ($LASTEXITCODE)" }
"compiled: AutoGLM-S2T.exe (" + (Get-Item -LiteralPath $exe).Length + " bytes)"

& (Join-Path $here "make-images.ps1") -SrcDir $tool -DstDir $plugin
