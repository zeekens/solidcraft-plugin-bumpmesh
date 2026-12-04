# BumpMesh Surface Texturing for SolidCraft

Add physical surface relief to a solid or a closed mesh. The plugin runs BumpMesh locally inside SolidCraft, previews the result, and bakes a separate mesh for STL or 3MF export. It includes 101 texture presets with thumbnails.

**Windows x64** · Requires SolidCraft 0.53.0 or newer. The Windows regression suite covers 0.53.0 and 0.54.1.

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

The texture picker shows a close-up of Brick and thumbnails for other presets. The yellow preview shows the connected side faces selected for the wrap.

![SolidCraft texture picker and Brick preview on a rounded box](docs/images/solidcraft-texture-gallery.png)

After **Apply**, the relief wraps around the rounded corner and leaves the top cap smooth.

![Baked Brick relief around the rounded corner, with the original body hidden](docs/images/solidcraft-baked-wrap.png)

## Use from a SolidCraft agent

The built-in Assistant and native MCP expose `solidcraft-bumpmesh.apply-bumpmesh` when the plugin is installed and enabled. A bake is one undoable operation. [SolidCraft plugin tool documentation](https://github.com/tangency-labs/solidcraft/blob/v0.54.1/docs/plugins.md#plugins-as-tools-for-agents)

```json
{
  "body": [{ "type": "body", "name": "Rounded box" }],
  "texture": "brick",
  "projection": "outline-wrap",
  "coverage": "whole-body",
  "spacing": 8.5,
  "depth": 0.7,
  "resolution": 1.1,
  "keep_caps": true
}
```

For `selected-surfaces` or `connected-fill`, set `coverage` and pass `include_faces`. Each reference uses `type: "face"`, the exact `body` name, and a zero-based `index` from `model.faces`. Connected fill also requires a `point` on the intended region. `view.pick` returns both values. Use `exclude_faces` for CAD faces to keep smooth.

## Build and test on Windows

Install Git, Node.js, Rust through `rustup`, and Visual Studio Build Tools with **Desktop development with C++**. Use the SolidCraft CLI for the tests and download `wasm-tools` 1.263.0 for Windows x64. The first build compiles Javy from pinned source with a checksum-verified WASI SDK. [Javy source](https://github.com/bytecodealliance/javy/tree/702f93bdcf6bfd3b6b9b47866889eb7a73d6bfd2) · [wasm-tools 1.263.0](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.263.0)

```powershell
npm ci --prefix engine --ignore-scripts
& .\scripts\build.ps1
& .\scripts\test-windows.ps1
```

If the tools are outside `PATH`, pass `-WasmToolsPath` to the build and `-SolidCraftCliPath` to the tests. The build also accepts a clean checkout at the pinned revision through `-JavySourcePath` and a previously downloaded WASI SDK archive through `-WasiSdkArchive`.

## Support the upstream projects

If you’d like to donate or contribute, please do so through the original projects. [BumpMesh by CNC Kitchen](https://github.com/CNCKitchen/stlTexturizer) · [SolidCraft by Tangency Labs](https://github.com/tangency-labs/solidcraft)

## License and credits

The plugin is AGPL-3.0-only and includes BumpMesh code by CNC Kitchen and contributors. See the notices for the pinned upstream revision, dependency licenses, and texture credits. [License](LICENSE) · [Notices](NOTICE.md) · [Contributing](CONTRIBUTING.md)
