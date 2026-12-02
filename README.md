# SolidCraft BumpMesh Plugin

An independent project that brings physical surface texturing into SolidCraft. **Apply Surface Texture** previews a procedural relief and bakes a separate mesh body inside the current design. The plugin runs locally in SolidCraft’s WebAssembly sandbox. SolidCraft handles STL and 3MF export.

**Status** Prototype 0.1.0, tested with SolidCraft 0.53.0 on Windows x64. It applies raised sinusoidal ridges to the uppermost flat, upward-facing surface of one closed top-level body. The relief leaves the perimeter pinned. The prototype uses SolidCraft’s bounded mesh commands, so fine sampling or large bodies can exceed the current transfer budget.

## Build and test on Windows

Install Rustup, `wasm-tools` 1.263.0, and SolidCraft 0.53.0 with `solidcraft-cli`. Rustup reads the repository’s toolchain pin and provides the `wasm32-unknown-unknown` target. Run these commands in PowerShell from the repository root.

```powershell
cargo test --locked
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

If the executables are outside `PATH`, provide `-WasmToolsPath` to the build script and `-SolidCraftCliPath` to the test script. The build writes the installable ZIP under `target`. The test script generates its fixtures under `target` and runs the plugin through SolidCraft’s command runtime.

In SolidCraft, install `target/solidcraft-bumpmesh-0.1.0.zip` from **Preferences → Plugins**. Select a body and use **Model → Plugins → Apply Surface Texture**. Set pattern spacing, relief height, and mesh resolution. The default values are 4 mm, 0.25 mm, and 1 mm respectively. Choose **Run** to create the textured copy, and select that copy for export.

- [Development plan](docs/development-plan.md) tracks milestones, Windows verification, and release gates.
- [Contributing](CONTRIBUTING.md) explains how to keep fixtures, commits, and release materials suitable for public distribution.

This project is independent of SolidCraft and CNC Kitchen. [SolidCraft](https://github.com/tangency-labs/solidcraft) · [BumpMesh](https://github.com/CNCKitchen/stlTexturizer)
