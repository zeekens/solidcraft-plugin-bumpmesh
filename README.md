# BumpMesh for SolidCraft

Turn a smooth surface into printable relief with 101 textures. BumpMesh runs locally in SolidCraft and creates a separate mesh, so you can keep the original body.

**[AI agents](#for-agents)** can use SolidCraft’s built-in MCP integration to select surfaces, apply textures and bake printable meshes automatically.

## Install on Windows x64

Download the plugin ZIP from the [latest release](https://github.com/zeekens/solidcraft-plugin-bumpmesh/releases/latest). In SolidCraft, open **Preferences → Plugins → Install plugin…**, select the ZIP and review the package before installing.

## Texture a body

1. Select one visible, closed body at the design root. Open **Model → BumpMesh Texture**.
2. Choose a texture and adjust the tile size and relief. Try **Brick 2** with **Outline wrap (Z)** for rounded corners.
3. Texture the **Whole body**, pick **Selected surfaces**, or use **Connected fill** to spread from a point. Use **Exclude faces** to keep areas smooth.
4. Turn on **Preview**, then click **Apply**. Hide the original and export the textured body as STL or 3MF.

![Choosing Brick 2, previewing the wrap and applying it around a rounded corner](docs/images/solidcraft-brick-workflow.gif)

Please direct donations and contributions to [BumpMesh](https://github.com/CNCKitchen/stlTexturizer) and [SolidCraft](https://github.com/tangency-labs/solidcraft).

[Build and test](CONTRIBUTING.md#build-and-test-on-windows) · [AGPL-3.0-only](LICENSE) · [Credits](NOTICE.md)

## For agents

**Install** if `solidcraft-bumpmesh.apply-bumpmesh` is missing from SolidCraft MCP `tools/list`. Call `execute` with these arguments.

```json
{"command":"plugin.install","params":{"url":"zeekens/solidcraft-plugin-bumpmesh","dry_run":true}}
```

Review the package and permissions. Repeat the call with the same `url`, replacing `dry_run` with the returned `approval` and `archive` hashes. Refresh `tools/list`.

**Run** `solidcraft-bumpmesh.apply-bumpmesh` with the exact name of a visible, closed root body from `document.inspect`. Dimensions are in millimetres.

```json
{
  "body": [{"type": "body", "name": "Rounded box"}],
  "texture": "brick",
  "projection": "outline-wrap",
  "spacing": 6,
  "depth": 0.25,
  "resolution": 1.6,
  "keep_caps": true
}
```

For `include_faces` and `exclude_faces`, use the index and interior point from the same pick, for example `{"type":"face","body":"Body1","index":3,"point":[20,5,2.5]}`. After an import or rebuild, call `model.faces` again and identify the intended surface by geometry. A saved index can refer to a different wall.

## Tested against

[SolidCraft 0.77.0](https://github.com/tangency-labs/solidcraft/releases/tag/v0.77.0) · [BumpMesh 1.5.5](https://github.com/CNCKitchen/stlTexturizer/tree/v1.5.5)

Plugin 0.7.1 on Windows passed face selection and exclusion, color preservation, preview, bake, undo/redo and MCP tests. All 11 STEP fixtures exported as watertight 3MF meshes and reopened successfully.
