# Contributing

Treat every branch and tag as eligible for eventual public release. Use small commits with one purpose and write summaries that describe the change. Review the staged diff and tracked filenames before committing. Keep unrelated work, personal notes, copied chat transcripts, and local build artifacts outside the tracked tree.

## Fixtures and diagnostics

- Generate synthetic geometry and heightmaps from source where possible. If a binary fixture is necessary, record its generator, provenance, and license, inspect its metadata, and add an exact ignore exception for the reviewed file.
- Keep credentials, private hostnames, user-specific paths, customer models, local configuration, screenshots with identifying details, and raw logs out of commits, issues prepared for publication, and release assets. Document configuration with placeholders. Use synthetic values in tests and scrub paths and model names from shared diagnostics.
- Give any copied code or texture asset a provenance record and verify redistribution terms before committing it. Code derived from CNC Kitchen’s BumpMesh follows that project’s AGPL-3.0-only terms. Resolve the package’s licensing and include the applicable source and notices before distributing a build. [BumpMesh contribution and licensing rules](https://github.com/CNCKitchen/stlTexturizer/blob/main/CONTRIBUTING.md)

## Commit and release review

- Use an intentionally public-safe Git author, committer, email, and signing identity. Check commit trailers, annotated tags, branch names, signed identities, binary metadata, and generated patches as well as file contents. A Git ignore rule only applies to untracked files.
- Before any public mirror or release, scan the committed history and refs being published, the working tree, and unpacked release artifacts. Review scanner findings without echoing secret values. Audit for private URLs and machine paths separately from the secret scan.
- If a credential enters Git, stop publication, revoke or rotate the credential, and review the affected refs. Remove sensitive content from the history and artifacts that would be published before syncing. Coordinate any rewrite of shared history with the repository owners.
- Keep publication and signing credentials in protected release automation with narrowly scoped access. Ordinary tests and builds use synthetic data and need no deployment credentials.

## Build and test on Windows

Install Git, Node.js, Rust through `rustup`, and Visual Studio Build Tools with **Desktop development with C++**. Use the SolidCraft CLI for the tests and download `wasm-tools` 1.263.0 for Windows x64. The build compiles QuickJS bytecode and the plugin with the same pinned Javy runtime and a checksum-verified WASI SDK. [Javy source](https://github.com/bytecodealliance/javy/tree/cb51172443df9ddd4bd100997a0de8fc90c9cfaf) · [wasm-tools 1.263.0](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.263.0)

```powershell
npm ci --prefix engine --ignore-scripts
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

If the tools are outside `PATH`, pass `-WasmToolsPath` to the build and `-SolidCraftCliPath` to the tests. The build also accepts a clean checkout at the pinned revision through `-JavySourcePath` and a previously downloaded WASI SDK archive through `-WasiSdkArchive`.

For a release, build the same commit in two clean directories with matching Windows, PowerShell, Node and toolchain versions. Include `engine/runtime/Cargo.lock` alongside the root Cargo lockfile and `engine/package-lock.json` in dependency scans. From the first build, compare the intermediate engine, final component and archive against the second build, then test the exact ZIP you intend to distribute.

```powershell
$other = '..\second-build\target'
$version = (Get-Content 'plugin/solidcraft-bumpmesh/plugin.json' -Raw | ConvertFrom-Json).version
foreach ($file in 'bumpmesh-engine.wasm', 'plugin/solidcraft-bumpmesh/solidcraft-bumpmesh.wasm', "solidcraft-bumpmesh-$version.zip") {
    $first = (Get-FileHash -LiteralPath "target/$file" -ErrorAction Stop).Hash
    if ($first -ne (Get-FileHash -LiteralPath "$other/$file" -ErrorAction Stop).Hash) { throw "Build mismatch in $file" }
    "$first  $file"
}
```
