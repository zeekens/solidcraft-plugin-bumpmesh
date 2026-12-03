# BumpMesh Surface Texturing for SolidCraft

**BumpMesh Texture** runs the original BumpMesh mesh pipeline inside SolidCraft’s WebAssembly sandbox. It previews on a selected solid and bakes a separate mesh body in the same design. SolidCraft handles STL and 3MF export. The experiment targets SolidCraft 0.53.0 on Windows x64.

## Use in SolidCraft

Install `target/solidcraft-bumpmesh-0.5.0-catalog.1.zip` from **Preferences → Plugins**. Select a closed top-level body and choose **Model → Plugins → BumpMesh Texture**. The texture picker shows pictures for all 101 presets from the pinned BumpMesh gallery, including Brick, Carbon Fiber, Twill and Roof Tiles. Set projection, relief height and mesh resolution. Preview uses a coarser mesh. **Run** bakes the selected settings.

Tile width sets both dimensions by default. Enable **Independent tile height** to set U and V separately. Offsets are measured in tile repeats before rotation, so `0.25` shifts by a quarter of a tile. Outline wrap fits a whole number of tiles around the body. Offsets shift the pattern at the join and rotations in multiples of 90° keep the join continuous.

Use **Exclude faces** to pick individual CAD faces on the selected body, including curved faces such as fillets. BumpMesh holds those faces smooth in both preview and bake. **Keep top and bottom smooth** independently applies the existing angle mask. If SolidCraft cannot match the body’s triangles to their CAD faces reliably, the plugin reports the problem before creating a mesh.

## Use from a SolidCraft agent

With the plugin installed and enabled, SolidCraft exposes `solidcraft-bumpmesh.apply-bumpmesh` to the built-in Assistant and through its native MCP tool list. The tool takes the same parameters as the form and bakes a separate mesh as one undoable operation. SolidCraft’s built-in Assistant asks for approval before running a plugin tool. [SolidCraft plugin tool documentation](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#plugins-as-tools-for-agents)

Example arguments for an Outline wrap on a body named `Body1`.

```json
{
  "body": [{ "type": "body", "name": "Body1" }],
  "texture": "brick",
  "projection": "outline-wrap",
  "spacing": 9.5,
  "independent_spacing": true,
  "spacing_v": 5.75,
  "offset_u": 0.25,
  "offset_v": -0.125,
  "rotation": 90,
  "depth": 0.7,
  "resolution": 1.1,
  "keep_caps": true
}
```

To exclude faces in an agent call, add `exclude_faces` as an array of face references. Each contains `type: "face"`, the exact `body` name and a zero-based `index` from `model.faces`.

## Build and test on Windows

Install Node.js, Javy 9.1.0, `wasm-tools` 1.263.0 and SolidCraft 0.53.0 with its CLI. From the repository root, run:

```powershell
npm ci --prefix engine --ignore-scripts
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

Use `-NodePath`, `-JavyPath`, `-WasmToolsPath`, and `-SolidCraftCliPath` for tools outside `PATH`. The installed plugin needs only SolidCraft. The build bundles the checked-in JavaScript and preset images into a single core WebAssembly module, links its private streams to the SolidCraft command interface, and packages the component under `target`.

The Windows harness checks all eight projections, placement with the upstream Brick texture, face exclusion and native MCP discovery, baking and undo. On the rounded box it verifies the source stays intact, relief reaches all four side walls and corners, the mesh is closed, Undo/Redo works, and the saved design still opens and exports STL and 3MF without the plugin. It also bakes the unmasked Roof Tiles box at 0.9 mm within the stock 35 billion-unit fuel allowance. SolidCraft 0.53 limits mesh transfers to 1 MiB per command call, and the plugin requests bounded fuel, memory, and runtime. Hide the source body in SolidCraft’s browser to inspect the texture by itself.

## Source and notices

The BumpMesh JavaScript is pinned to [upstream a2f8db6](https://github.com/CNCKitchen/stlTexturizer/tree/a2f8db6af96ecbec21e5861ccba673519f91b59e) and is reused for refinement, regularization, UV projection, displacement, decimation, and repair. The plugin uses SolidCraft’s built-in form, viewport, and command sandbox. See [NOTICE.md](NOTICE.md) for the AGPL-3.0-only source, dependency versions and texture attribution. To refresh the vendored maps and preview images, run `node engine/import-textures.mjs <path-to-bumpmesh-checkout>` with Git and FFmpeg available. Normal builds use the checked-in assets.

The earlier Rust outline prototype is available on `experiment/bumpmesh-outline-wrap`. [Development plan](docs/development-plan.md) · [Contributing](CONTRIBUTING.md)
