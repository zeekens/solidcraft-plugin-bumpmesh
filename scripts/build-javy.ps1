[CmdletBinding()]
param(
    [string] $SourcePath,
    [string] $WasiSdkArchive
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$revision = '702f93bdcf6bfd3b6b9b47866889eb7a73d6bfd2'
$upstream = 'https://github.com/bytecodealliance/javy.git'
$rust = '1.99.1'
$sdkName = 'wasi-sdk-34.0-x86_64-windows'
$sdkSha256 = 'CCCB5C323A9B34F0349A9B09E8804A0A7632C68C3310F4B5F437ED57D7E71D8F'
$repo = Split-Path -Parent $PSScriptRoot
$tools = Join-Path $repo '.tools'
$null = New-Item -ItemType Directory -Force -Path $tools

if ($SourcePath) {
    $source = (Resolve-Path -LiteralPath $SourcePath).Path
} else {
    $source = Join-Path $tools "javy-$revision"
    if (-not (Test-Path -LiteralPath (Join-Path $source '.git'))) {
        & git init $source | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Could not initialize the pinned Javy checkout.' }
    }
    $null = & git --no-replace-objects -C $source rev-parse --verify --quiet HEAD
    if ($LASTEXITCODE -ne 0) {
        & git --no-replace-objects -C $source fetch --no-tags --depth=1 $upstream $revision | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Could not fetch the pinned Javy revision.' }
        & git --no-replace-objects -C $source -c core.longpaths=true checkout --detach $revision | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Could not check out the pinned Javy revision.' }
    }
}
$head = & git --no-replace-objects -C $source rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $head -cne $revision) { throw "Javy must be checked out at $revision." }
$changes = & git --no-replace-objects -C $source status --porcelain --untracked-files=normal
if ($LASTEXITCODE -ne 0 -or $changes) { throw 'The pinned Javy checkout must be clean.' }

if ($WasiSdkArchive) {
    $archive = (Resolve-Path -LiteralPath $WasiSdkArchive).Path
} else {
    $archive = Join-Path $tools "$sdkName.tar.gz"
    if (-not (Test-Path -LiteralPath $archive)) {
        $download = Join-Path $tools ([IO.Path]::GetRandomFileName())
        try {
            & curl.exe --fail --location --retry 2 --output $download `
                "https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-34/$sdkName.tar.gz" | Out-Host
            if ($LASTEXITCODE -ne 0) { throw 'Could not download the pinned WASI SDK.' }
            if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash -cne $sdkSha256) {
                throw 'WASI SDK download failed SHA-256 verification.'
            }
            Move-Item -LiteralPath $download -Destination $archive
        } finally {
            if (Test-Path -LiteralPath $download) { Remove-Item -LiteralPath $download }
        }
    }
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne $sdkSha256) {
    throw 'WASI SDK archive does not match the official 34.0 Windows x64 release.'
}

$unpack = Join-Path $tools ([IO.Path]::GetRandomFileName())
$buildSource = Join-Path $tools ([IO.Path]::GetRandomFileName())
$target = Join-Path $tools 'javy-target'
$lockPatch = Join-Path $PSScriptRoot 'javy-serde-json.patch'
$null = New-Item -ItemType Directory -Path $unpack
$previous = @{}
$worktreeReady = $false
$locationChanged = $false
try {
    # Apply the dependency update in an isolated worktree so the source stays at
    # the pinned upstream revision, including when a caller supplies a checkout.
    & git --no-replace-objects -C $source -c core.autocrlf=false -c core.longpaths=true worktree add --detach $buildSource $revision | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage the pinned Javy checkout.' }
    $worktreeReady = $true
    & git -C $buildSource -c core.autocrlf=false apply --index $lockPatch
    if ($LASTEXITCODE -ne 0) { throw 'Could not apply the pinned Javy dependency update.' }

    Push-Location -LiteralPath $buildSource
    $locationChanged = $true

    # Execute only a fresh extraction of the checksum-verified archive.
    & tar.exe -xzf $archive -C $unpack
    if ($LASTEXITCODE -ne 0) { throw 'Could not unpack the verified WASI SDK.' }
    $sdk = Join-Path $unpack $sdkName
    $clang = Join-Path $sdk 'bin/clang.exe'
    $resource = & $clang --print-resource-dir
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $resource 'include/stddef.h'))) {
        throw 'Could not locate the WASI Clang resource directory.'
    }

    & rustup toolchain install $rust --profile minimal --target wasm32-wasip1 --no-self-update | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Could not prepare the pinned Javy Rust toolchain.' }

    $cargoHome = if ($env:CARGO_HOME) { $env:CARGO_HOME } else { Join-Path $env:USERPROFILE '.cargo' }
    # Keep local paths out of the compiled artifacts.
    $pathFlags = @("--remap-path-prefix=$buildSource=/javy", "--remap-path-prefix=$cargoHome=/cargo")
    $wasiFlags = @('-C', 'target-feature=+simd128', "--remap-path-prefix=$sdk=/wasi-sdk") + $pathFlags
    $environment = @{
        WASI_SDK = $sdk
        LIBCLANG_PATH = (Split-Path -Parent $clang)
        BINDGEN_EXTRA_CLANG_ARGS_wasm32_wasip1 = "-resource-dir=`"$resource`""
        RQUICKJS_SYS_NO_WASI_SDK = '0'
        CARGO_TARGET_DIR = $target
        CARGO_PROFILE_RELEASE_LTO = 'off'
        CARGO_ENCODED_RUSTFLAGS = ($wasiFlags -join [char]31)
    }
    foreach ($key in $environment.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $environment[$key], 'Process')
    }
    # Javy's CLI build script reads plugin.wasm from the worktree's own target directory.
    & cargo "+$rust" build --locked --release --target wasm32-wasip1 --package javy-plugin --target-dir (Join-Path $buildSource 'target') | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the pinned Javy runtime.' }
    $env:CARGO_ENCODED_RUSTFLAGS = ((@('-C', 'target-feature=+crt-static') + $pathFlags) -join [char]31)
    & cargo "+$rust" build --locked --release --target x86_64-pc-windows-msvc --package javy-cli | Out-Host
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the pinned Javy compiler.' }
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
    if ($locationChanged) { Pop-Location }
    if ($worktreeReady) {
        & git -C $source worktree remove --force $buildSource | Out-Host
        if ($LASTEXITCODE -ne 0) { Write-Warning "Could not remove temporary Javy worktree $buildSource" }
    }
    $staging = (Resolve-Path -LiteralPath $unpack).Path
    if ((Split-Path -Parent $staging) -ne (Resolve-Path -LiteralPath $tools).Path) {
        throw 'WASI SDK staging directory is outside the build tools directory.'
    }
    Remove-Item -LiteralPath $staging -Recurse -Force
}

(Resolve-Path -LiteralPath (Join-Path $target 'x86_64-pc-windows-msvc/release/javy.exe')).Path
