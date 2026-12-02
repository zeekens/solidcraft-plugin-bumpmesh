# SolidCraft BumpMesh Plugin

An independent project that brings physical surface texturing into SolidCraft. **Apply Surface Texture** previews a procedural relief and bakes a separate mesh body inside the current design. The plugin runs locally in SolidCraft’s WebAssembly sandbox. SolidCraft handles STL and 3MF export.

**Status** Outline-wrap experiment 0.3.0-outline.1, for SolidCraft 0.53.0 on Windows x64. It textures one closed top-level body using a local Rust WebAssembly implementation. Large bodies or fine sampling can exceed SolidCraft’s mesh transfer limits.

## Patterns and projections

Choose from sinusoidal **Ribs**, **Carbon twill** with alternating raised strands, **Staggered bricks**, **Rounded bumps**, and **Diamond knurl**. Pattern spacing sets the size of one repeat tile. Relief height caps outward displacement.

- **Top face** textures the highest upward-facing flat surface and pins its boundary.
- **Cylindrical (Z)** wraps near-vertical exterior walls around the body's local Z axis. It fits a whole number of repeats around the circumference and keeps flat caps in place.
- **BumpMesh outline wrap (Z)** follows the perimeter of successive cross-sections around the body's local Z axis. It fits whole repeats along the exterior side walls and around their rounded corners. The top and bottom caps stay smooth.
- **Triplanar** blends three perpendicular projections using the surface normal. It can cover compound curves and keeps a flat lowest face in place when present.

Cylindrical projection uses a circular mapping. Triplanar blends across changing surface orientations and can soften pattern detail in those areas. Outline wrap needs exterior cross-sections that surround the body's bounding-box center and supports up to 256 mm of height within the table and mesh budgets. Each result is a baked mesh copy that you can export from the design.

## Build and test on Windows

Install Rustup, `wasm-tools` 1.263.0, and SolidCraft 0.53.0 with `solidcraft-cli`. Rustup reads the repository’s toolchain pin and provides the `wasm32-unknown-unknown` target. Run these commands in PowerShell from the repository root.

```powershell
cargo test --locked
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

If the executables are outside `PATH`, provide `-WasmToolsPath` to the build script and `-SolidCraftCliPath` to the test script. The build writes the installable ZIP under `target`. The test script generates its fixtures under `target` and runs the plugin through SolidCraft’s command runtime.

In SolidCraft, install `target/solidcraft-bumpmesh-0.3.0-outline.1.zip` from **Preferences → Plugins**. Select a body and use **Model → Plugins → Apply Surface Texture**. For the outline test select **Rounded bumps** and **BumpMesh outline wrap (Z)**, with 9.5 mm pattern spacing, 0.35 mm relief height, and 1.1 mm mesh resolution. The Windows test generates a 22 × 16 × 10 mm box with a 3 mm fillet on each vertical edge. Choose **Run** to create the textured copy, and select that copy for export.

## Upstream code and verification

The outline mode ports the cross-section tables and side UV mapping from a [pinned BumpMesh revision](https://github.com/CNCKitchen/stlTexturizer/tree/a2f8db6af96ecbec21e5861ccba673519f91b59e). Rust unit tests compare 66 UV samples of a drafted rounded box against the original JavaScript, including probes on both sides of the seam. The reference fixture is included in source, and `node scripts/outline-reference.mjs BUMPMESH_CHECKOUT` regenerates it from that revision. Node is used for regenerating the fixture. The installed plugin runs entirely inside the SolidCraft sandbox.

This experiment distributes the combined plugin under [AGPL-3.0-only](LICENSE). See [the notices](NOTICE.md) for attribution and the port's scope.

- [Development plan](docs/development-plan.md) tracks milestones, Windows verification, and release gates.
- [Contributing](CONTRIBUTING.md) explains how to keep fixtures, commits, and release materials suitable for public distribution.

This project is independent of SolidCraft and CNC Kitchen. [SolidCraft](https://github.com/tangency-labs/solidcraft) · [BumpMesh](https://github.com/CNCKitchen/stlTexturizer)
