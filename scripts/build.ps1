[CmdletBinding()]
param(
    [string] $WasmToolsPath = 'wasm-tools',
    [string] $NodePath = 'node',
    [string] $JavyPath = 'javy'
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = Split-Path -Parent $PSScriptRoot
$wasmTools = (Get-Command -Name $WasmToolsPath -CommandType Application -ErrorAction Stop).Source
$node = (Get-Command -Name $NodePath -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$javy = (Get-Command -Name $JavyPath -CommandType Application -ErrorAction Stop).Source
$javyVersion = & $javy --version
if ($LASTEXITCODE -ne 0 -or $javyVersion -ne 'javy 9.1.0') { throw 'This build requires Javy 9.1.0.' }
$target = Join-Path $repo 'target'
$sourceManifest = Join-Path $repo 'plugin/solidcraft-bumpmesh/plugin.json'
$manifest = Get-Content -LiteralPath $sourceManifest -Raw | ConvertFrom-Json

if ($manifest.id -ne 'solidcraft-bumpmesh' -or $manifest.runtime.module -ne 'solidcraft-bumpmesh.wasm') {
    throw 'The source manifest must identify the solidcraft-bumpmesh package and component.'
}
if ($manifest.version -notmatch '^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$') {
    throw 'The source manifest must have a version suitable for the archive name.'
}

$engineJs = Join-Path $target 'bumpmesh-engine.js'
$engineWasm = Join-Path $target 'bumpmesh-engine.wasm'
$streamWasm = Join-Path $target 'streams.wasm'
$engineLinked = Join-Path $target 'bumpmesh-engine-linked.wasm'
$engineOptimized = Join-Path $target 'bumpmesh-engine-optimized.wasm'
$engineTyped = Join-Path $target 'bumpmesh-engine-typed.wasm'
$package = Join-Path $target 'plugin/solidcraft-bumpmesh'
$null = New-Item -ItemType Directory -Force -Path $package
$component = Join-Path $package $manifest.runtime.module

& $node (Join-Path $repo 'engine/bundle.mjs') $engineJs $package
if ($LASTEXITCODE -ne 0) { throw 'BumpMesh bundling failed. Install the pinned build dependencies with npm ci --prefix engine.' }
& $javy build -C deterministic=y -C source=omitted -J event-loop=y -J simd-json-builtins=n $engineJs -o $engineWasm
if ($LASTEXITCODE -ne 0) { throw 'Javy could not compile the bundled BumpMesh engine.' }
& $wasmTools parse (Join-Path $repo 'engine/streams.wat') -o $streamWasm
if ($LASTEXITCODE -ne 0) { throw 'The private stream adapter did not compile.' }
& $node (Join-Path $repo 'engine/node_modules/binaryen/bin/wasm-merge') $engineWasm javy $streamWasm wasi_snapshot_preview1 --all-features -o $engineLinked
if ($LASTEXITCODE -ne 0) { throw 'Could not link BumpMesh to its in-memory streams.' }
& $node (Join-Path $repo 'engine/node_modules/binaryen/bin/wasm-opt') $engineLinked --all-features -O3 -o $engineOptimized
if ($LASTEXITCODE -ne 0) { throw 'Could not optimize the linked BumpMesh engine.' }
& $wasmTools component embed (Join-Path $repo 'wit/plugin.wit') $engineOptimized --world surface-texture -o $engineTyped
if ($LASTEXITCODE -ne 0) { throw 'Could not attach the SolidCraft interface to the engine module.' }
& $wasmTools component new $engineTyped -o $component
if ($LASTEXITCODE -ne 0) { throw 'Could not wrap the SolidCraft plugin component.' }
& $wasmTools validate --features component-model $component
if ($LASTEXITCODE -ne 0) { throw 'The component failed WebAssembly validation.' }

$packageManifest = Join-Path $package 'plugin.json'
$packageEntries = @('plugin.json', $manifest.runtime.module, 'texture-credits.json')
$builtManifest = Get-Content -LiteralPath $packageManifest -Raw | ConvertFrom-Json
foreach ($option in $builtManifest.runtime.entries[0].input_schema.properties.texture.oneOf) {
    $image = $option.'x-solidcraft-image'
    if ($image -notmatch '^previews/[a-z0-9-]+\.png$') { throw 'Invalid bundled preview path.' }
    $packageEntries += $image
}
$packageNotice = Join-Path $package 'NOTICE.md'
Copy-Item -LiteralPath (Join-Path $repo 'NOTICE.md') -Destination $packageNotice
$packageEntries += 'NOTICE.md'
$packageLicense = Join-Path $package 'LICENSE'
Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination $packageLicense
$packageEntries += 'LICENSE'
foreach ($license in @('LICENSE-MIT', 'LICENSE-APACHE')) {
    $packageLicense = Join-Path $package $license
    Copy-Item -LiteralPath (Join-Path $repo "wit/licenses/$license") -Destination $packageLicense
    $packageEntries += $license
}
foreach ($license in @('THREE-MIT.txt', 'QUICKJS-MIT.txt', 'JAVY-APACHE-LLVM.txt')) {
    $packageLicense = Join-Path $package $license
    Copy-Item -LiteralPath (Join-Path $repo "vendor/licenses/$license") -Destination $packageLicense
    $packageEntries += $license
}

# Include only the current manifest's preview assets, even on an incremental build.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = Join-Path $target "$($manifest.id)-$($manifest.version).zip"
$pendingArchive = Join-Path $target ([System.IO.Path]::GetRandomFileName())
try {
    $zip = [System.IO.Compression.ZipFile]::Open($pendingArchive, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($entry in $packageEntries) {
            [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $zip, (Join-Path $package $entry), $entry, [System.IO.Compression.CompressionLevel]::Optimal)
        }
    } finally {
        $zip.Dispose()
    }
    Move-Item -LiteralPath $pendingArchive -Destination $archive -Force
} finally {
    if (Test-Path -LiteralPath $pendingArchive) { Remove-Item -LiteralPath $pendingArchive }
}
Write-Host "Built SolidCraft plugin package at $package"
Write-Host "Built installable archive at $archive"
