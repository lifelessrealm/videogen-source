[CmdletBinding()]
param([string]$OutputFile = (Join-Path $PSScriptRoot 'Video-Gen-Setup.exe'),
      [switch]$RefreshHost)

# Build from a source checkout using the local .NET Framework compiler. This
# never launches the installer or downloads the private runtime or any models.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Split-Path -Parent $PSScriptRoot
$studio = Join-Path $source 'studio'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw 'This build requires 64-bit Windows with .NET Framework 4.8.'
}
$dest = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputFile)
if ([IO.Path]::GetExtension($dest) -ne '.exe' -or $dest.Contains('"')) {
    throw 'Choose an .exe file for -OutputFile.'
}
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest)) | Out-Null
$windows = Join-Path $PSScriptRoot 'windows'
$publishedHost = Join-Path $windows 'VideoGenHost.exe'
if ($dest -eq $publishedHost) { throw 'Use a separate path for the completed installer.' }

function Add-StudioEntry([IO.Compression.ZipArchive]$Bundle, [string]$Name) {
    $file = Get-Item -LiteralPath (Join-Path $source $Name)
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected file type at $Name."
    }
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $Bundle,$file.FullName,$Name,[IO.Compression.CompressionLevel]::Optimal)
}

# Restrict the bundle to the release surface. Do not recurse through a user's
# working directory, model cache, Python bytecode, native builds or test data.
$payload = Join-Path ([IO.Path]::GetTempPath()) ('vg-' + [guid]::NewGuid().ToString('N') + '.zip')
$work = Join-Path ([IO.Path]::GetTempPath()) ('vg-host-' + [guid]::NewGuid().ToString('N'))
$bootstrap = Join-Path $work 'VideoGenHost.exe'
[IO.Directory]::CreateDirectory($work) | Out-Null
try {
    $archive = [IO.Compression.ZipFile]::Open($payload,[IO.Compression.ZipArchiveMode]::Create)
    try {
        Add-StudioEntry $archive 'desktop/bootstrap.ps1'
        Add-StudioEntry $archive 'desktop/base.txt'
        Add-StudioEntry $archive 'studio/VideoGen.ico'
        foreach ($file in Get-ChildItem -LiteralPath $studio -File | Sort-Object Name) {
            if ($file.Name -match '^[-a-zA-Z0-9_]+[.](py|txt)$' -or $file.Name -match '^[-a-zA-Z0-9_]+-models[.]json$') {
                Add-StudioEntry $archive ('studio/' + $file.Name)
            }
        }
        foreach ($file in Get-ChildItem -LiteralPath (Join-Path $studio 'web') -File | Sort-Object Name) {
            if ($file.Name -match '^[-a-zA-Z0-9_]+[.](js|css|html|svg|jpg|woff2)$') {
                Add-StudioEntry $archive ('studio/web/' + $file.Name)
            }
        }
    } finally { $archive.Dispose() }

    $verify = [IO.Compression.ZipFile]::OpenRead($payload)
    try {
        $count = $verify.Entries.Count
        foreach ($required in @('studio/server.py','studio/desktop_host.py','studio/web/index.html','studio/web/app.js')) {
            if (!$verify.GetEntry($required)) { throw "Missing required file $required." }
        }
        $html = [IO.File]::ReadAllText((Join-Path $studio 'web\index.html'))
        foreach ($href in [regex]::Matches($html,'(?:href|src)="/([-A-Za-z0-9_]+[.][A-Za-z0-9]+)')) {
            $key = 'studio/web/' + $href.Groups[1].Value
            if (!$verify.GetEntry($key)) { throw "Missing web asset $key." }
        }
    } finally { $verify.Dispose() }

    $icon = Join-Path $studio 'VideoGen.ico'
    $code = Join-Path $PSScriptRoot 'Setup.cs'
    $options = @('/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
        '/reference:System.dll','/reference:System.Core.dll','/reference:System.Drawing.dll',
        '/reference:System.Windows.Forms.dll','/reference:System.IO.Compression.dll',
        '/reference:System.IO.Compression.FileSystem.dll',"/win32icon:$icon",
        "/out:$bootstrap",$code)
    & $compiler @options
    if ($LASTEXITCODE -ne 0) { throw 'Windows installer compilation failed.' }
    if ($RefreshHost) {
        [IO.Directory]::CreateDirectory($windows) | Out-Null
        [IO.File]::Copy($bootstrap,$publishedHost,$true)
        $pins = [ordered]@{
            source = (Get-FileHash -LiteralPath $code -Algorithm SHA256).Hash.ToLowerInvariant()
            icon = (Get-FileHash -LiteralPath $icon -Algorithm SHA256).Hash.ToLowerInvariant()
            host = (Get-FileHash -LiteralPath $publishedHost -Algorithm SHA256).Hash.ToLowerInvariant()
        }
        [IO.File]::WriteAllText((Join-Path $windows 'host.json'),($pins | ConvertTo-Json),[Text.Encoding]::ASCII)
    }
    # Keep the unsigned PE length 8-byte aligned. SignTool appends the certificate
    # table here, leaving the payload and fixed footer untouched.
    $bytes = [IO.File]::ReadAllBytes($payload)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = $sha.ComputeHash($bytes) } finally { $sha.Dispose() }
    $writer = [IO.BinaryWriter]::new([IO.File]::Open($bootstrap,'Append','Write','None'))
    try {
        while (($writer.BaseStream.Position + $bytes.Length + 56) % 8 -ne 0) { $writer.Write([byte]0) }
        $offset = $writer.BaseStream.Position
        $writer.Write($bytes)
        $writer.Write([Text.Encoding]::ASCII.GetBytes('VGPKG001'))
        $writer.Write([long]$offset)
        $writer.Write([long]$bytes.Length)
        $writer.Write([byte[]]$digest)
    } finally { $writer.Dispose() }
    [IO.File]::Copy($bootstrap,$dest,$true)
    Write-Output "Built $dest with $count files. The runtime and model weights are downloaded separately."
} finally {
    if (Test-Path -LiteralPath $bootstrap -PathType Leaf) { Remove-Item -LiteralPath $bootstrap }
    [IO.Directory]::Delete($work,$false)
    if (Test-Path -LiteralPath $payload -PathType Leaf) { Remove-Item -LiteralPath $payload }
}
