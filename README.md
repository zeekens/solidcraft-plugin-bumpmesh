# BumpMesh Surface Texturing for SolidCraft

**BumpMesh Texture** runs the original BumpMesh mesh pipeline inside SolidCraft’s WebAssembly sandbox. It previews on a selected solid and bakes a separate mesh body in the same design. SolidCraft handles STL and 3MF export. The experiment targets SolidCraft 0.53.0 on Windows x64.

## Use in SolidCraft

Install `target/solidcraft-bumpmesh-0.6.0-surfaces.3.zip` from **Preferences → Plugins**. Select a closed top-level body and choose **Model → Plugins → BumpMesh Texture**. The texture picker shows pictures for all 101 presets from the pinned BumpMesh gallery, including Brick, Carbon Fiber, Twill and Roof Tiles. Set projection, relief height and mesh resolution. Preview uses a coarser mesh. **Run** bakes the selected settings and checks the mesh for crossing surfaces and coplanar overlaps before adding a feature.

Tile width sets both dimensions by default. Enable **Independent tile height** to set U and V separately. Offsets are measured in tile repeats before rotation, so `0.25` shifts by a quarter of a tile. Outline wrap fits a whole number of tiles around the body. Offsets shift the pattern at the join and rotations in multiples of 90° keep the join continuous.

If Outline wrap cannot follow a concave outline, the dialog reports the reason and suggests **Cylindrical**. With narrow slots, lower relief or change the coverage if displaced surfaces cross. A check that runs out of its work budget also leaves the bake unapplied.

**Texture coverage** controls where relief is applied. Every coverage mode uses the projection set in the dialog.

- **Whole body** covers the body. **Keep top and bottom smooth** applies the existing cap angle mask.
- **Selected surfaces** covers the CAD faces you click in **Surfaces to texture**, including individual fillets, tops and bottoms.
- **Connected fill** starts from a point you click in **Surfaces to texture**. It follows shared triangle edges up to **Maximum fill angle**. The default 20° can follow a smoothly tessellated fillet while stopping at a sharp edge. Use it for imported STL and 3MF meshes, where SolidCraft supplies one viewport face pick per mesh body. Import 3MF bodies at the root before opening the plugin.

**Exclude faces** keeps picked CAD faces smooth and stops a connected fill from crossing those faces. Preview shows the resulting coverage before baking. Exact face masks and connected fill check a supplied point against its face index. If a crowded assembly exceeds the face-matching limits, hide unrelated bodies and run again.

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

Set `coverage` to `selected-surfaces` or `connected-fill` and provide `include_faces`. Each reference contains `type: "face"`, the exact `body` name and a zero-based `index` from `model.faces`. For connected fill also supply a `point` on the intended region, for example use the position and face index returned by `view.pick`. Set `fill_angle` in degrees to override 20°. Use the same face reference shape in `exclude_faces` to keep CAD faces smooth.

## Build and test on Windows

Install Node.js, Rust through `rustup`, and SolidCraft 0.53.0 or later with its CLI. Download the official Windows x64 binaries for Javy 9.1.0 and `wasm-tools` 1.263.0. The build verifies those executable hashes before launching the tools and checks the finished component’s import allowlist. Use a clean, unprivileged workspace for release builds. [Javy 9.1.0](https://github.com/bytecodealliance/javy/releases/tag/v9.1.0) · [wasm-tools 1.263.0](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.263.0)

Run the following from the repository root.

```powershell
npm ci --prefix engine --ignore-scripts
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

Use `-NodePath`, `-JavyPath`, `-WasmToolsPath`, and `-SolidCraftCliPath` for tools outside `PATH`. The installed plugin needs only SolidCraft. The build links the bundled BumpMesh JavaScript, the Rust mesh validator, and the SolidCraft command adapter into one WebAssembly component under `target`.

The Windows harness checks all eight projections, placement with the upstream Brick texture, face exclusion and native MCP discovery, baking and undo. The MCP regression also verifies that both selection modes can texture a top face while keeping the walls and bottom smooth, and rejects missing picks and out-of-date fill points. On the rounded box the harness verifies that the source stays intact, relief reaches all four side walls and corners, the mesh is closed, Undo/Redo works, and the saved design still opens and exports STL and 3MF without the plugin. It also bakes the unmasked Roof Tiles box at 0.9 mm within the stock 35 billion-unit fuel allowance. SolidCraft 0.53 limits mesh transfers to 1 MiB per command call, and the plugin requests bounded fuel, memory, and runtime. Hide the source body in SolidCraft’s browser to inspect the texture by itself.

## Source and notices

The BumpMesh JavaScript is pinned to [upstream a2f8db6](https://github.com/CNCKitchen/stlTexturizer/tree/a2f8db6af96ecbec21e5861ccba673519f91b59e) and is reused for refinement, regularization, UV projection, displacement, decimation, and repair. The plugin uses SolidCraft’s built-in form, viewport, and command sandbox. See [NOTICE.md](NOTICE.md) for the AGPL-3.0-only source, dependency versions and texture attribution. To refresh the vendored maps and preview images, run `node engine/import-textures.mjs <path-to-bumpmesh-checkout>` with Git and FFmpeg available. Normal builds use the checked-in assets.

The earlier Rust outline prototype is available on `experiment/bumpmesh-outline-wrap`. [Development plan](docs/development-plan.md) · [Contributing](CONTRIBUTING.md)
