# SolidCraft BumpMesh Plugin

An independent project that brings physical surface texturing into SolidCraft. **Apply Surface Texture** previews a procedural relief and bakes a separate mesh body inside the current design. The plugin runs locally in SolidCraft’s WebAssembly sandbox. SolidCraft handles STL and 3MF export.

**Status** Prototype 0.2.0, tested with SolidCraft 0.53.0 on Windows x64. It textures one closed top-level body using a local Rust WebAssembly implementation. Large bodies or fine sampling can exceed SolidCraft’s mesh transfer limits.

## Patterns and projections

Choose from sinusoidal **Ribs**, **Carbon twill** with alternating raised strands, **Staggered bricks**, **Rounded bumps**, and **Diamond knurl**. Pattern spacing sets the size of one repeat tile. Relief height caps outward displacement.

- **Top face** textures the highest upward-facing flat surface and pins its boundary.
- **Cylindrical (Z)** wraps near-vertical exterior walls around the body's local Z axis. It fits a whole number of repeats around the circumference and keeps flat caps in place.
- **Triplanar** blends three perpendicular projections using the surface normal. It can cover compound curves and keeps a flat lowest face in place when present.

Cylindrical projection uses a circular mapping. Triplanar blends across changing surface orientations and can soften pattern detail in those areas. Arbitrary outline wrapping, face masks, and custom heightmaps are outside the current prototype. Each result is a baked mesh copy that you can export from the design.

## Build and test on Windows

Install Rustup, `wasm-tools` 1.263.0, and SolidCraft 0.53.0 with `solidcraft-cli`. Rustup reads the repository’s toolchain pin and provides the `wasm32-unknown-unknown` target. Run these commands in PowerShell from the repository root.

```powershell
cargo test --locked
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

If the executables are outside `PATH`, provide `-WasmToolsPath` to the build script and `-SolidCraftCliPath` to the test script. The build writes the installable ZIP under `target`. The test script generates its fixtures under `target` and runs the plugin through SolidCraft’s command runtime.

In SolidCraft, install `target/solidcraft-bumpmesh-0.2.0.zip` from **Preferences → Plugins**. Select a body and use **Model → Plugins → Apply Surface Texture**. Select the pattern and projection, then set the pattern spacing, relief height, and mesh resolution. The default is top-face ribs with 4 mm spacing, 0.25 mm relief, and 1 mm resolution. The comparison samples use 9.5 mm spacing, 0.4 mm relief, and 0.65 mm resolution. Choose **Run** to create the textured copy, and select that copy for export.

- [Development plan](docs/development-plan.md) tracks milestones, Windows verification, and release gates.
- [Contributing](CONTRIBUTING.md) explains how to keep fixtures, commits, and release materials suitable for public distribution.

This project is independent of SolidCraft and CNC Kitchen. [SolidCraft](https://github.com/tangency-labs/solidcraft) · [BumpMesh](https://github.com/CNCKitchen/stlTexturizer)
