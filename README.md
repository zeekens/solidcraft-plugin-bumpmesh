# BumpMesh Surface Texturing for SolidCraft

Add physical surface relief to a solid or a closed mesh. The plugin runs BumpMesh locally inside SolidCraft, previews the result, and bakes a separate mesh for STL or 3MF export. It includes 101 texture presets with thumbnails.

**Windows x64** · Requires SolidCraft 0.53.0 or newer. Version 0.7.0 embeds BumpMesh 1.5.5 and was tested with SolidCraft 0.53.0 and 0.68.0.

## Install

On SolidCraft 0.54.1, open **Preferences → Plugins → Install from URL…**, paste `https://github.com/zeekens/solidcraft-plugin-bumpmesh`, and choose **Review package**. To install from disk, download the plugin ZIP and open **Preferences → Plugins → Install plugin…**. [Plugin releases](https://github.com/zeekens/solidcraft-plugin-bumpmesh/releases) · [SolidCraft installation guide](https://github.com/tangency-labs/solidcraft/blob/v0.54.1/docs/plugins.md#installing)

## Texture a body

1. Select one visible, closed body at the design root. Move an imported STL or 3MF body to the root if it opens inside a component.
2. Open **Model → BumpMesh Texture**. Choose a preset, projection, tile size, and relief. **Outline wrap (Z)** follows rounded corners. Use **Cylindrical** if the outline cannot be wrapped.
3. Set **Texture coverage** to control which surfaces receive relief.

   | Coverage | Use it to |
   | --- | --- |
   | **Whole body** | Texture the body. Turn on **Keep top and bottom smooth** to skip the caps. |
   | **Selected surfaces** | Texture the CAD faces you click, including fillets. |
   | **Connected fill** | Start at a point on a solid or imported mesh. Fill crosses shared edges up to **Maximum fill angle**, which defaults to 20°. |

   **Exclude faces** keeps picked CAD faces smooth and stops a connected fill from crossing them.

4. Turn on **Preview**, then click **Apply** or **Run** to bake. The bake checks for surface intersections before adding a feature. Hide the source body to inspect the result, then select the textured body for export.

**Mesh resolution** sets a target spacing. Preview uses at least 1.6 mm. For **Selected surfaces** and **Connected fill**, the plugin splits the longest selected edges first. A bake can reach 8,192 vertices or 16,384 triangles before reaching the target everywhere. The timeline feature then says **mesh limit reached**. To concentrate detail, select fewer surfaces. To make a pattern easier to see on a coarse mesh, increase its tile size.

The example wraps **Brick 2** around a 14 × 11 × 6 mm rounded mesh with evenly tessellated sides. It uses **Outline wrap (Z)** and **Keep top and bottom smooth**, with a 10 × 8 mm tile, 0.17 mm relief height, and 0.80 mm mesh resolution. Search for `Brick` in the texture picker to see both brick presets.

![SolidCraft texture picker filtered to Brick and Brick 2](docs/images/solidcraft-texture-gallery.png)

The GIF shows texture selection, the quick preview, and a short orbit of the baked mesh.

![Selecting Brick 2, previewing the wrap, and applying it in SolidCraft](docs/images/solidcraft-brick-workflow.gif)

After **Apply**, the brick courses continue around the corner and the top cap stays smooth.

![Baked Brick 2 relief across both sides of a rounded corner with a smooth top cap](docs/images/solidcraft-baked-wrap.png)

## Use from a SolidCraft agent

The built-in Assistant and native MCP expose `solidcraft-bumpmesh.apply-bumpmesh` when the plugin is installed and enabled. A bake is one undoable operation. [SolidCraft plugin tool documentation](https://github.com/tangency-labs/solidcraft/blob/v0.54.1/docs/plugins.md#plugins-as-tools-for-agents)

```json
{
  "body": [{ "type": "body", "name": "Rounded box" }],
  "texture": "brick-2",
  "projection": "outline-wrap",
  "coverage": "whole-body",
  "independent_spacing": true,
  "spacing": 10,
  "spacing_v": 8,
  "depth": 0.17,
  "resolution": 0.8,
  "keep_caps": true
}
```

For `selected-surfaces` or `connected-fill`, set `coverage` and pass `include_faces`. Each reference uses `type: "face"`, the exact `body` name, and a zero-based `index` from `model.faces`. Connected fill also requires a `point` on the intended region. `view.pick` returns both values. Use `exclude_faces` for CAD faces to keep smooth.

Check the result for `resolution_limited: true` when the selected region fills the mesh budget. The body name stays unchanged by this warning.

## Build and test on Windows

Install Git, Node.js, Rust through `rustup`, and Visual Studio Build Tools with **Desktop development with C++**. Use the SolidCraft CLI for the tests and download `wasm-tools` 1.263.0 for Windows x64. The build compiles QuickJS bytecode and the plugin with the same pinned Javy runtime and a checksum-verified WASI SDK. [Javy source](https://github.com/bytecodealliance/javy/tree/702f93bdcf6bfd3b6b9b47866889eb7a73d6bfd2) · [wasm-tools 1.263.0](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.263.0)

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

## Support the upstream projects

If you’d like to donate or contribute, please do so through the original projects. [BumpMesh by CNC Kitchen](https://github.com/CNCKitchen/stlTexturizer) · [SolidCraft by Tangency Labs](https://github.com/tangency-labs/solidcraft)

## License and credits

The plugin is AGPL-3.0-only and includes BumpMesh code by CNC Kitchen and contributors. See the notices for the pinned upstream revision, dependency licenses, and texture credits. [License](LICENSE) · [Notices](NOTICE.md) · [Contributing](CONTRIBUTING.md)
