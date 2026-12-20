[CmdletBinding()]
param(
    [string] $WasmToolsPath = 'wasm-tools',
    [string] $NodePath = 'node',
    [string] $JavySourcePath,
    [string] $WasiSdkArchive
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$repo = Split-Path -Parent $PSScriptRoot
$wasmTools = (Get-Command -Name $WasmToolsPath -CommandType Application -ErrorAction Stop).Source
$node = (Get-Command -Name $NodePath -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$rustc = (Get-Command -Name rustc -CommandType Application -ErrorAction Stop).Source
# Windows x64 executable hash from the upstream release archive.
if ((Get-FileHash -LiteralPath $wasmTools -Algorithm SHA256).Hash -ne '3BE416990124225FB4B683C8ADD1D910EA5BCCB67DE0963DAB13A5599B685829') {
    throw 'wasm-tools executable does not match the official 1.263.0 Windows x64 release.'
}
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
$validatorWasm = Join-Path $target 'bumpmesh-validator.wasm'
$engineLinked = Join-Path $target 'bumpmesh-engine-linked.wasm'
$engineOptimized = Join-Path $target 'bumpmesh-engine-optimized.wasm'
$engineTyped = Join-Path $target 'bumpmesh-engine-typed.wasm'
$package = Join-Path $target 'plugin/solidcraft-bumpmesh'
$null = New-Item -ItemType Directory -Force -Path $package
$component = Join-Path $package $manifest.runtime.module

& $node (Join-Path $repo 'engine/bundle.mjs') $engineJs $package
if ($LASTEXITCODE -ne 0) { throw 'BumpMesh bundling failed. Install the pinned build dependencies with npm ci --prefix engine.' }
& (Join-Path $PSScriptRoot 'build-javy.ps1') -SourcePath $JavySourcePath -WasiSdkArchive $WasiSdkArchive `
    -NodePath $node -EngineJs $engineJs -EngineWasm $engineWasm
& $wasmTools parse (Join-Path $repo 'engine/streams.wat') -o $streamWasm
if ($LASTEXITCODE -ne 0) { throw 'The private stream adapter did not compile.' }
Push-Location -LiteralPath $repo
try {
    & $rustc --edition=2024 --target=wasm32-unknown-unknown --crate-type=cdylib -O -C panic=abort -C strip=symbols -C lto=fat -C codegen-units=1 `
        '-C' 'link-arg=--import-memory=javy,memory' '-C' 'link-arg=--export=__stack_pointer' `
        "--remap-path-prefix=$repo=/source" (Join-Path $repo 'engine/mesh-intersections.rs') -o $validatorWasm
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the mesh intersection validator.' }
} finally {
    Pop-Location
}
# The validator borrows Javy's memory. Its only storage must come from the
# bridge, since a fixed linker data segment would overwrite Javy's state.
$validatorWat = & $wasmTools print --skeleton $validatorWasm
if ($LASTEXITCODE -ne 0 -or ($validatorWat -cmatch '^\s*\(data\b')) {
    throw 'The mesh validator contains fixed data in shared guest memory.'
}
& $node (Join-Path $PSScriptRoot 'test-streams.mjs') $streamWasm $validatorWasm
if ($LASTEXITCODE -ne 0) { throw 'The private stream adapter failed its isolation checks.' }
& $node (Join-Path $repo 'engine/node_modules/binaryen/bin/wasm-merge') $engineWasm javy $streamWasm wasi_snapshot_preview1 $validatorWasm mesh-validator --all-features -o $engineLinked
if ($LASTEXITCODE -ne 0) { throw 'Could not link BumpMesh to its in-memory streams.' }
& $node (Join-Path $repo 'engine/node_modules/binaryen/bin/wasm-opt') $engineLinked --all-features -O3 -o $engineOptimized
if ($LASTEXITCODE -ne 0) { throw 'Could not optimize the linked BumpMesh engine.' }
& $wasmTools component embed (Join-Path $repo 'wit/plugin.wit') $engineOptimized --world surface-texture -o $engineTyped
if ($LASTEXITCODE -ne 0) { throw 'Could not attach the SolidCraft interface to the engine module.' }
& $wasmTools component new $engineTyped -o $component
if ($LASTEXITCODE -ne 0) { throw 'Could not wrap the SolidCraft plugin component.' }
& $wasmTools validate --features component-model $component
if ($LASTEXITCODE -ne 0) { throw 'The component failed WebAssembly validation.' }
$world = & $wasmTools component wit $component
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the final component interface.' }
$imports = @($world | ForEach-Object {
    if ($_ -cmatch '^\s*import\s+([^;{]+)[;{]') { $Matches[1].Trim() }
})
$allowedImports = @('craft:plugin/commands@0.2.0', 'craft:plugin/control@0.2.0', 'craft:plugin/types@0.2.0')
if (($imports | Sort-Object) -join ',' -cne ($allowedImports -join ',')) {
    throw 'The final component imports do not match the SolidCraft interface allowlist.'
}

$packageManifest = Join-Path $package 'plugin.json'
$packageEntries = @('plugin.json', $manifest.runtime.module, 'texture-credits.json')
$builtManifest = Get-Content -LiteralPath $packageManifest -Raw | ConvertFrom-Json
foreach ($option in $builtManifest.runtime.entries[0].input_schema.properties.texture.oneOf) {
    $image = $option.'x-solidcraft-image'
    if ($image -notmatch '^previews/[a-z0-9-]+\.png$') { throw 'Invalid bundled preview path.' }
    $packageEntries += $image
}
function Copy-PackageText {
    param([string] $Path)
    # Git checkout line endings must not affect the installable ZIP.
    $text = [IO.File]::ReadAllText((Join-Path $repo $Path)).Replace("`r`n", "`n")
    [IO.File]::WriteAllText((Join-Path $package (Split-Path -Leaf $Path)), $text, [Text.UTF8Encoding]::new($false))
}
Copy-PackageText 'NOTICE.md'
Copy-PackageText 'LICENSE'
$packageEntries += @('NOTICE.md', 'LICENSE')
foreach ($license in @('LICENSE-MIT', 'LICENSE-APACHE')) {
    Copy-PackageText "wit/licenses/$license"
    $packageEntries += $license
}
foreach ($license in @('THREE-MIT.txt', 'QUICKJS-MIT.txt', 'JAVY-APACHE-LLVM.txt')) {
    Copy-PackageText "vendor/licenses/$license"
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
            $item = $zip.CreateEntry($entry, [System.IO.Compression.CompressionLevel]::Optimal)
            $item.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
            $source = [IO.File]::OpenRead((Join-Path $package $entry))
            try {
                $destination = $item.Open()
                try { $source.CopyTo($destination) } finally { $destination.Dispose() }
            } finally { $source.Dispose() }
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
