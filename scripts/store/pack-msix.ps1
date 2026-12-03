# Build an unsigned MSIX package for Microsoft Store submission.
#
# The Microsoft Store re-signs the package after validation, so this script does
# not sign, does not create signing material and does not install the package.
# It only copies the release executable and notices, creates the four Store
# logos with System.Drawing, fills the manifest and calls makeappx.exe.
#
# Run from the repository root:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\store\pack-msix.ps1 `
#     -ExePath target\release\booksmith-tauri.exe `
#     -IdentityName "PartnerCenter.Identity.Name" `
#     -Publisher "CN=00000000-0000-0000-0000-000000000000" `
#     -PublisherDisplayName "Publisher display name"

[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$ExePath,

  [string]$OutDir = 'target\msix',

  [Parameter(Mandatory = $true)]
  [string]$IdentityName,

  [Parameter(Mandatory = $true)]
  [string]$Publisher,

  [Parameter(Mandatory = $true)]
  [string]$PublisherDisplayName,

  [string]$Version,

  [string]$MakeAppx
)

$ErrorActionPreference = 'Stop'

function Get-FullPathFrom([string]$Path) {
  if ([System.IO.Path]::IsPathRooted($Path)) {
    return [System.IO.Path]::GetFullPath($Path)
  }
  $base = (Get-Location).ProviderPath
  return [System.IO.Path]::GetFullPath((Join-Path $base $Path))
}

function ConvertTo-XmlText([string]$Value) {
  if ($null -eq $Value) {
    throw 'Cannot write a null value into the manifest.'
  }
  return [System.Security.SecurityElement]::Escape($Value)
}

function Normalize-MsixVersion([string]$Value) {
  if ([string]::IsNullOrWhiteSpace($Value)) {
    throw 'Version is empty.'
  }
  $candidate = $Value.Trim()
  if ($candidate -notmatch '^[0-9]+\.[0-9]+\.[0-9]+(\.[0-9]+)?$') {
    throw "Version '$candidate' must have the form X.Y.Z or X.Y.Z.0 with numeric parts."
  }
  $parts = $candidate.Split('.')
  if ($parts.Count -eq 3) {
    $candidate = $candidate + '.0'
    $parts = $candidate.Split('.')
  }
  if ($parts[3] -ne '0') {
    throw "The fourth version part must be 0 for the Microsoft Store; got '$($parts[3])' in '$candidate'."
  }
  foreach ($part in $parts) {
    $number = [uint64]0
    if (-not [uint64]::TryParse($part, [ref]$number) -or $number -gt 65535) {
      throw "Version part '$part' must be a number between 0 and 65535."
    }
  }
  return $candidate
}

function New-PaddedPng {
  param(
    [string]$SourcePath,
    [string]$DestinationPath,
    [int]$Width,
    [int]$Height
  )

  $source = $null
  $canvas = $null
  $graphics = $null
  try {
    $source = [System.Drawing.Image]::FromFile($SourcePath)
    if ($source.Width -gt $Width -or $source.Height -gt $Height) {
      throw "Source image '$SourcePath' ($($source.Width)x$($source.Height)) does not fit in $($Width)x$($Height); it must never be resampled."
    }

    $canvas = New-Object System.Drawing.Bitmap($Width, $Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $graphics = [System.Drawing.Graphics]::FromImage($canvas)
    $graphics.Clear([System.Drawing.Color]::Transparent)
    $graphics.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::NearestNeighbor
    $graphics.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
    $graphics.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::None
    $graphics.CompositingMode = [System.Drawing.Drawing2D.CompositingMode]::SourceOver

    $offsetX = [int][Math]::Floor(($Width - $source.Width) / 2)
    $offsetY = [int][Math]::Floor(($Height - $source.Height) / 2)
    $graphics.DrawImage($source, $offsetX, $offsetY, $source.Width, $source.Height)

    $canvas.Save($DestinationPath, [System.Drawing.Imaging.ImageFormat]::Png)
  }
  finally {
    if ($null -ne $graphics) { $graphics.Dispose() }
    if ($null -ne $canvas) { $canvas.Dispose() }
    if ($null -ne $source) { $source.Dispose() }
  }
}

if ([string]::IsNullOrWhiteSpace($IdentityName)) {
  throw 'IdentityName is required.'
}
if ([string]::IsNullOrWhiteSpace($PublisherDisplayName)) {
  throw 'PublisherDisplayName is required.'
}
if ([string]::IsNullOrWhiteSpace($Publisher) -or -not $Publisher.StartsWith('CN=', [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Publisher must start with 'CN=' (Partner Center Package/Identity/Publisher)."
}

$RepoRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$ExeFull = Get-FullPathFrom $ExePath
if (-not (Test-Path -LiteralPath $ExeFull -PathType Leaf)) {
  throw "Executable not found: $ExeFull"
}

$OutDirFull = Get-FullPathFrom $OutDir
$LayoutFull = [System.IO.Path]::GetFullPath((Join-Path $OutDirFull 'layout'))
$outPrefix = $OutDirFull.TrimEnd([char[]]@([System.IO.Path]::DirectorySeparatorChar, [System.IO.Path]::AltDirectorySeparatorChar)) + [System.IO.Path]::DirectorySeparatorChar
if (-not $LayoutFull.StartsWith($outPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "Refusing to clean a layout folder outside OutDir: $LayoutFull"
}

if ([string]::IsNullOrWhiteSpace($Version)) {
  $configPath = Join-Path $RepoRoot 'src-tauri\tauri.conf.json'
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    throw "Version was not given and tauri.conf.json was not found: $configPath"
  }
  $config = Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $Version = [string]$config.version
}
$Version = Normalize-MsixVersion $Version

if ([string]::IsNullOrWhiteSpace($MakeAppx)) {
  $kitsRoots = @(
    'C:\Program Files (x86)\Windows Kits\10\bin',
    (Join-Path $env:ProgramFiles 'Windows Kits\10\bin')
  )
  $MakeAppxPath = $null
  foreach ($kitsRoot in $kitsRoots) {
    if (-not (Test-Path -LiteralPath $kitsRoot -PathType Container)) { continue }
    $versions = @(Get-ChildItem -LiteralPath $kitsRoot -Directory |
      Where-Object { $_.Name -match '^\d+\.\d+\.\d+\.\d+$' } |
      Sort-Object { [version]$_.Name } -Descending)
    foreach ($versionDir in $versions) {
      $candidate = Join-Path $versionDir.FullName 'x64\makeappx.exe'
      if (Test-Path -LiteralPath $candidate -PathType Leaf) {
        $MakeAppxPath = $candidate
        break
      }
    }
    if ($null -ne $MakeAppxPath) { break }
  }
  if ($null -eq $MakeAppxPath) {
    throw 'makeappx.exe was not found under Windows Kits\10\bin. Pass -MakeAppx with its full path.'
  }
}
else {
  $MakeAppxPath = Get-FullPathFrom $MakeAppx
  if (-not (Test-Path -LiteralPath $MakeAppxPath -PathType Leaf)) {
    throw "makeappx.exe not found: $MakeAppxPath"
  }
}

$licenseSource = Join-Path $RepoRoot 'LICENSE'
$noticesSource = Join-Path $RepoRoot 'docs\legal\THIRD-PARTY-NOTICES.md'
$templatePath = Join-Path $RepoRoot 'packaging\msix\AppxManifest.template.xml'
foreach ($required in @($licenseSource, $noticesSource, $templatePath)) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) {
    throw "Required file not found: $required"
  }
}

$iconRoot = Join-Path $RepoRoot 'src-tauri\icons'
$assetSpecs = @(
  @{ Source = '32x32.png'; Name = 'Square44x44Logo.png'; Width = 44; Height = 44 },
  @{ Source = '128x128.png'; Name = 'Square150x150Logo.png'; Width = 150; Height = 150 },
  @{ Source = '128x128.png'; Name = 'Wide310x150Logo.png'; Width = 310; Height = 150 },
  @{ Source = '32x32.png'; Name = 'StoreLogo.png'; Width = 50; Height = 50 }
)
foreach ($spec in $assetSpecs) {
  $sourcePath = Join-Path $iconRoot $spec.Source
  if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) {
    throw "Icon source not found: $sourcePath"
  }
}

Write-Host "Preparing layout: $LayoutFull"
if (Test-Path -LiteralPath $LayoutFull) {
  $layoutItem = Get-Item -LiteralPath $LayoutFull -Force
  if (($layoutItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) {
    throw "Refusing to clean a layout folder that is a reparse point: $LayoutFull"
  }
  Remove-Item -LiteralPath $LayoutFull -Recurse -Force
}
$assetsDir = Join-Path $LayoutFull 'Assets'
New-Item -ItemType Directory -Path $assetsDir -Force | Out-Null

Copy-Item -LiteralPath $ExeFull -Destination (Join-Path $LayoutFull 'BookSmith.exe') -Force
Copy-Item -LiteralPath $licenseSource -Destination (Join-Path $LayoutFull 'LICENSE.txt') -Force
Copy-Item -LiteralPath $noticesSource -Destination (Join-Path $LayoutFull 'THIRD-PARTY-NOTICES.md') -Force

Add-Type -AssemblyName System.Drawing
foreach ($spec in $assetSpecs) {
  $sourcePath = Join-Path $iconRoot $spec.Source
  $destinationPath = Join-Path $assetsDir $spec.Name
  New-PaddedPng -SourcePath $sourcePath -DestinationPath $destinationPath -Width $spec.Width -Height $spec.Height
  Write-Host ("  Asset {0}: {1}x{2}" -f $spec.Name, $spec.Width, $spec.Height)
}

$manifest = Get-Content -LiteralPath $templatePath -Raw -Encoding UTF8
$manifest = $manifest.Replace('{{IDENTITY_NAME}}', (ConvertTo-XmlText $IdentityName))
$manifest = $manifest.Replace('{{PUBLISHER}}', (ConvertTo-XmlText $Publisher))
$manifest = $manifest.Replace('{{PUBLISHER_DISPLAY_NAME}}', (ConvertTo-XmlText $PublisherDisplayName))
$manifest = $manifest.Replace('{{VERSION}}', (ConvertTo-XmlText $Version))

$manifestPath = Join-Path $LayoutFull 'AppxManifest.xml'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($manifestPath, $manifest, $utf8NoBom)

$msixName = "BookSmith_${Version}_x64.msix"
$msixPath = Join-Path $OutDirFull $msixName
New-Item -ItemType Directory -Path $OutDirFull -Force | Out-Null

Write-Host "Packing: $msixPath"
& $MakeAppxPath pack /d $LayoutFull /p $msixPath /o /h SHA256
if ($LASTEXITCODE -ne 0) {
  throw "makeappx.exe failed with exit code $LASTEXITCODE."
}
if (-not (Test-Path -LiteralPath $msixPath -PathType Leaf)) {
  throw "makeappx.exe reported success but the package was not created: $msixPath"
}

$hash = Get-FileHash -LiteralPath $msixPath -Algorithm SHA256
Write-Host ''
Write-Host ("MSIX: {0}" -f $msixPath)
Write-Host ("SHA256: {0}" -f $hash.Hash)
