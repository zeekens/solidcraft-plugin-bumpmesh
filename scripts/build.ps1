[CmdletBinding()]
param(
    [string] $WasmToolsPath = 'wasm-tools',
    [string] $CargoPath = 'cargo'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = Split-Path -Parent $PSScriptRoot
$cargo = (Get-Command -Name $CargoPath -CommandType Application -ErrorAction Stop).Source
$wasmTools = (Get-Command -Name $WasmToolsPath -CommandType Application -ErrorAction Stop).Source
$target = Join-Path $repo 'target'
$sourceManifest = Join-Path $repo 'plugin/solidcraft-bumpmesh/plugin.json'
$manifest = Get-Content -LiteralPath $sourceManifest -Raw | ConvertFrom-Json

if ($manifest.id -ne 'solidcraft-bumpmesh' -or $manifest.runtime.module -ne 'solidcraft-bumpmesh.wasm') {
    throw 'The source manifest must identify the solidcraft-bumpmesh package and component.'
}
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$') {
    throw 'The source manifest must have a version suitable for the archive name.'
}

$saveRustFlags = $env:CARGO_ENCODED_RUSTFLAGS
$separator = [char]0x1f
$pathMappings = @()
if ($env:USERPROFILE) { $pathMappings += @($env:USERPROFILE, '/user') }
$cargoHome = $env:CARGO_HOME
if (-not $cargoHome -and $env:USERPROFILE) { $cargoHome = Join-Path $env:USERPROFILE '.cargo' }
if ($cargoHome) { $pathMappings += @($cargoHome, '/cargo') }
$pathMappings += @($repo, '/source')
$remapFlags = for ($index = 0; $index -lt $pathMappings.Count; $index += 2) {
    $from = $pathMappings[$index]
    $to = $pathMappings[$index + 1]
    foreach ($spelling in (@($from, $from.Replace('\', '/')) | Select-Object -Unique)) {
        "--remap-path-prefix=$spelling=$to"
    }
}
$env:CARGO_ENCODED_RUSTFLAGS = $remapFlags -join $separator

Push-Location -LiteralPath $repo
try {
    & $cargo build --locked --release --target wasm32-unknown-unknown --target-dir $target
    if ($LASTEXITCODE -ne 0) { throw 'Cargo could not build the locked Wasm target.' }
} finally {
    Pop-Location
    $env:CARGO_ENCODED_RUSTFLAGS = $saveRustFlags
}

$module = Join-Path $target 'wasm32-unknown-unknown/release/solidcraft_bumpmesh.wasm'
$package = Join-Path $target 'plugin/solidcraft-bumpmesh'
$null = New-Item -ItemType Directory -Force -Path $package
$component = Join-Path $package $manifest.runtime.module

& $wasmTools component new $module -o $component
if ($LASTEXITCODE -ne 0) { throw 'wasm-tools could not wrap the module as a component.' }
& $wasmTools validate --features component-model $component
if ($LASTEXITCODE -ne 0) { throw 'The component failed WebAssembly validation.' }

$packageManifest = Join-Path $package 'plugin.json'
Copy-Item -LiteralPath $sourceManifest -Destination $packageManifest
$packageFiles = @($packageManifest, $component)
$packageNotice = Join-Path $package 'NOTICE.md'
Copy-Item -LiteralPath (Join-Path $repo 'NOTICE.md') -Destination $packageNotice
$packageFiles += $packageNotice
$packageLicense = Join-Path $package 'LICENSE'
Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination $packageLicense
$packageFiles += $packageLicense
foreach ($license in @('LICENSE-MIT', 'LICENSE-APACHE')) {
    $packageLicense = Join-Path $package $license
    Copy-Item -LiteralPath (Join-Path $repo "wit/licenses/$license") -Destination $packageLicense
    $packageFiles += $packageLicense
}

$archive = Join-Path $target "$($manifest.id)-$($manifest.version).zip"
Compress-Archive -LiteralPath $packageFiles -DestinationPath $archive -Force
Write-Host "Built SolidCraft plugin package at $package"
Write-Host "Built installable archive at $archive"
