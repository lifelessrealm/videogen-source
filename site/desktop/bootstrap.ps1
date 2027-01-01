param([string]$Destination = (Join-Path $env:LOCALAPPDATA 'Video Gen'), [switch]$CheckOnly, [switch]$NoShortcut, [switch]$NoLaunch)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12
$root=[IO.Path]::GetFullPath($Destination).TrimEnd('\')
if($root.Length -lt 4 -or $root -notmatch '^[A-Za-z]:\\'){throw 'Choose a dedicated folder on a local drive.'}
$tag=[guid]::NewGuid().ToString('N')
$guard=$null
try {
if(!$CheckOnly){
  $data=Join-Path $root 'Data'
  New-Item -ItemType Directory -Path $data -Force | Out-Null
  try {$guard=[IO.File]::Open((Join-Path $data 'studio.lock'),'OpenOrCreate','ReadWrite','None')}
  catch [IO.IOException] {throw 'Close Video Gen and let its queue finish, then try setup again.'}
}
$source=Split-Path -Parent $PSScriptRoot
$tools=Join-Path $root 'Tools'
New-Item -ItemType Directory -Path $tools -Force | Out-Null
$env:UV_CACHE_DIR=Join-Path $root 'Cache\uv'
$env:UV_PYTHON_INSTALL_DIR=Join-Path $tools 'python'
$env:UV_NATIVE_TLS='true'
$uv=Join-Path $tools 'uv.exe'
if(!(Test-Path -LiteralPath $uv)){
  Write-Host 'Getting the verified setup tool...'
  $wheel=Join-Path $tools 'uv-0.9.26.zip'
  Invoke-WebRequest 'https://files.pythonhosted.org/packages/07/5d/eb80c6eff2a9f7d5cf35ec84fda323b74aa0054145db28baf72d35a7a301/uv-0.9.26-py3-none-win_amd64.whl' -OutFile $wheel -UseBasicParsing
  if((Get-FileHash -LiteralPath $wheel).Hash -ne '0315fc321f5644b12118f9928086513363ed9b29d74d99f1539fda1b6b5478ab'){throw 'Setup tool checksum mismatch.'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip=[IO.Compression.ZipFile]::OpenRead($wheel)
  try {
    $exe=$zip.Entries | Where-Object Name -eq 'uv.exe' | Select-Object -First 1
    [IO.Compression.ZipFileExtensions]::ExtractToFile($exe,$uv)
  } finally { $zip.Dispose() }
  Remove-Item -LiteralPath $wheel
}
$venv=Join-Path $root '.studio-env'
$python=Join-Path $venv 'Scripts\python.exe'
if(!(Test-Path -LiteralPath $python)){
  Write-Host 'Preparing private Python for Video Gen...'
  & $uv venv --no-config --python 3.12 --managed-python $venv
  if($LASTEXITCODE -ne 0){ & $uv venv --no-config --python 3.12 $venv }
  if($LASTEXITCODE -ne 0){throw 'Python setup failed. Check your internet connection.'}
}
Write-Host 'Installing desktop, editing and media tools...'
& $uv pip install --no-config --python $python --require-hashes -r (Join-Path $source 'studio\base-windows.txt')
if($LASTEXITCODE -ne 0){throw 'Could not install studio dependencies.'}
& $python -B -c "import cryptography, numpy, scipy, av, webview, aiohttp, PIL, ffmpeg_binaries as f; f.init(); print('Video tools:', f.FFMPEG_PATH, f.FFPROBE_PATH)"
if($LASTEXITCODE -ne 0){throw 'Local runtime check failed.'}
if(Test-Path -LiteralPath (Join-Path $root 'Models\Faces\inswapper_128_fp16.onnx')){
  Write-Host 'Preparing the existing Face pack for this version of Python...'
  & $uv pip install --no-config --python $python 'onnxruntime==1.24.4' 'onnx==1.20.1' 'opencv-python-headless==4.13.0.92'
  if($LASTEXITCODE -ne 0){throw 'Could not migrate the Face runtime.'}
  & $python -B -s -c "import cv2, onnx, onnxruntime"
  if($LASTEXITCODE -ne 0){throw 'Face runtime check failed.'}
}
if($CheckOnly){return}
if(!(Test-Path -LiteralPath (Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Microsoft\EdgeWebView\Application')) -and !(Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Microsoft\EdgeWebView\Application'))){
  $installer=Join-Path $tools 'WebView2Setup.exe'
  Invoke-WebRequest 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $installer -UseBasicParsing
  $sig=Get-AuthenticodeSignature -FilePath $installer
  if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'CN=Microsoft Corporation,'){throw 'Microsoft runtime signature check failed.'}
  $setup=Start-Process -WindowStyle Hidden -FilePath $installer -ArgumentList '/silent','/install' -Wait -PassThru
  if($setup.ExitCode -ne 0){throw 'Install the Microsoft Edge WebView2 runtime, then reopen setup.'}
}
$live=Join-Path $root 'studio'
if($root -ne $source){
  $pending=Join-Path $root "studio-new-$tag"
  $backup=Join-Path $root "studio-backup-$tag"
  Copy-Item -LiteralPath (Join-Path $source 'studio') -Destination $pending -Recurse
  if((Resolve-Path -LiteralPath $pending).Path -ne "$root\studio-new-$tag" -or
     [IO.Path]::GetDirectoryName($live) -ne $root -or
     [IO.Path]::GetDirectoryName($backup) -ne $root -or
     (Test-Path -LiteralPath $backup)){throw 'Unexpected installation paths.'}
  if(Test-Path -LiteralPath $live){
    if(!(Test-Path -LiteralPath (Join-Path $live 'VideoGen.ico'))){throw 'Select an empty Video Gen installation folder.'}
    if((Get-Item -LiteralPath $live).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected install path.'}
    if((Resolve-Path -LiteralPath $live).Path -ne "$root\studio" -or [IO.Path]::GetDirectoryName($backup) -ne $root){throw 'Invalid studio path.'}
    Move-Item -LiteralPath $live -Destination $backup
  }
  try {Move-Item -LiteralPath $pending -Destination $live}
  catch {if(Test-Path -LiteralPath $backup){Move-Item -LiteralPath $backup -Destination $live};throw}
}
$pythonw=Join-Path $venv 'Scripts\pythonw.exe'
$argsList='-B -s "'+(Join-Path $live 'server.py')+'" --desktop'
$cmd=Join-Path $root 'Video Gen.cmd'
if($root -ne $source){
  if(Test-Path -LiteralPath $cmd){Copy-Item -LiteralPath $cmd -Destination (Join-Path $root "Video Gen-$tag.cmd.bak")}
  @(
    '@echo off'
    'cd /d "%~dp0"'
    'start "" "%~dp0.studio-env\Scripts\pythonw.exe" -B -s "%~dp0studio\server.py" --desktop'
  ) | Set-Content -LiteralPath $cmd -Encoding ASCII
}
if(!$NoShortcut){
  $shell=New-Object -ComObject WScript.Shell
  $desktopLink=Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) 'Video Gen.lnk'
  if(Test-Path -LiteralPath $desktopLink){
    Copy-Item -LiteralPath $desktopLink -Destination (Join-Path $root "Video Gen-$tag.lnk.bak")
  }
  $link=$shell.CreateShortcut($desktopLink)
  $link.TargetPath=$pythonw
  $link.Arguments=$argsList
  $link.WorkingDirectory=$root
  $link.IconLocation=(Join-Path $live 'VideoGen.ico')
  $link.Save()
}
Write-Host "Video Gen is ready at $root"
 } finally { if($guard){$guard.Dispose()} }
if(!$NoLaunch){Start-Process -FilePath $pythonw -ArgumentList $argsList -WorkingDirectory $root -WindowStyle Normal}
