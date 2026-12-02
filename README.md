# BumpMesh Surface Texturing for SolidCraft

**BumpMesh Texture** runs the original BumpMesh mesh pipeline inside SolidCraft’s WebAssembly sandbox. It previews on a selected solid and bakes a separate mesh body in the same design. SolidCraft handles STL and 3MF export. The experiment targets SolidCraft 0.53.0 on Windows x64.

## Use in SolidCraft

Install `target/solidcraft-bumpmesh-0.4.0-engine.2.zip` from **Preferences → Plugins**. Select a closed top-level body and choose **Model → Plugins → BumpMesh Texture**. Choose **Twill** or **Roof Tiles**, the projection, tile spacing, relief height, and mesh resolution. Enable **Keep top and bottom smooth** to apply BumpMesh’s angle masks. Preview uses a coarser mesh. **Run** bakes the selected settings.

The form offers Outline wrap, Triplanar, Cubic, Cylindrical, Spherical, and Planar XY/XZ/YZ. The rounded-box fixture uses Roof Tiles, Outline wrap, 9.5 mm spacing, 0.7 mm relief and 1.1 mm resolution. The integrated version currently covers a single preset layer. Paint masks, custom heightmap import, stamp placement, and layer editing require additional SolidCraft UI and data integration.

## Build and test on Windows

Install Node.js, Javy 9.1.0, `wasm-tools` 1.263.0 and SolidCraft 0.53.0 with its CLI. From the repository root, run:

```powershell
npm ci --prefix engine --ignore-scripts
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

Use `-NodePath`, `-JavyPath`, `-WasmToolsPath`, and `-SolidCraftCliPath` for tools outside `PATH`. The installed plugin needs only SolidCraft. The build bundles the checked-in JavaScript and preset images into a single core WebAssembly module, links its private streams to the SolidCraft command interface, and packages the component under `target`.

The Windows harness checks all eight projections. On the rounded box it verifies the source stays intact, relief reaches all four side walls and corners, the mesh is closed, Undo/Redo works, and the saved design still opens and exports STL and 3MF without the plugin. The harness also bakes the box at 0.9 mm within the stock 35 billion-unit fuel allowance. SolidCraft 0.53 limits mesh transfers to 1 MiB per command call, and the plugin requests bounded fuel, memory, and runtime. Hide the source body in SolidCraft’s browser to inspect the texture by itself.

## Source and notices

The BumpMesh JavaScript is pinned to [upstream a2f8db6](https://github.com/CNCKitchen/stlTexturizer/tree/a2f8db6af96ecbec21e5861ccba673519f91b59e) and is reused for refinement, regularization, UV projection, displacement, decimation, and repair. The plugin uses SolidCraft’s built-in form, viewport, and command sandbox. See [NOTICE.md](NOTICE.md) for the AGPL-3.0-only source, dependency versions and texture attribution.

The earlier Rust outline prototype is available on `experiment/bumpmesh-outline-wrap`. [Development plan](docs/development-plan.md) · [Contributing](CONTRIBUTING.md)
