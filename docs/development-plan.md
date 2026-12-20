# Native SolidCraft Surface Texture Plugin Development Plan

## Product and baseline

Build an installable SolidCraft command named **Apply Surface Texture**. Use the existing ribbon, selection controls, and viewport. The user selects a body, chooses a pattern, sets its scale and depth in millimetres, and applies the result as a separate printable mesh. The source body stays editable. Applying the texture is one undoable operation. Normal SolidCraft export writes the textured body to STL or 3MF. The plugin runs entirely in SolidCraft’s sandbox with no account, browser, companion process, or credentials.

The initial prototype targets SolidCraft 0.53.0 on Windows x64. It computes a procedural pattern in a single-memory Rust WebAssembly component and inserts the result as an embedded native mesh. It uses SolidCraft’s component-local mesh coordinates in millimetres. [SolidCraft 0.53.0 runtime](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugin-runtime.md) · [Plugin author guide](https://docs.solidcraft.io/dev/plugins.html)

## Milestones

| State | Milestone | Exit evidence |
| --- | --- | --- |
| Complete | Repository bootstrap | Ignore rules precede the plan in history. The plan records the host experiment and release boundaries. |
| Complete | Native Rust prototype | A native plugin run displaces a synthetic solid, adds a closed mesh, and passes numeric, undo, redo, reopen and export checks. |
| Complete | Pattern and curved-surface prototype | Four new textures pass Windows tests in all three projection modes on a plate, cylinder, and sphere. |
| Complete | BumpMesh outline-wrap experiment | The Rust port matches upstream BumpMesh side UVs at 66 sample points and bakes a wrapped rounded box in SolidCraft on Windows. The experiment branch carries its AGPL source and notices. |
| Complete | Upstream BumpMesh pipeline in SolidCraft | The original JavaScript pipeline previews and bakes real preset heightmaps through the native form. The Windows harness verifies the rounded box and all eight exposed projections. |
| Complete | Windows qualification on three reference shapes | The rounded box, cylinder, and sphere pass native preview, bake, undo, redo, STL and 3MF at 1.1 mm. The rounded box’s 0.9 mm refusal is reproduced and traced to its fuel limit. |
| Complete | Rounded-box packing optimization | The 0.9 mm box passes native preview, bake, undo, redo, STL and 3MF on Windows at the original 35 billion-unit allowance. Its 3MF model data matches the original high-fuel diagnostic exactly. |
| Complete | Texture placement and native agent access | The host form and the native MCP tool apply Staggered Bricks with independent tile dimensions, U/V offset and rotation. Windows checks cover the wrap, closed exports and matching desktop and agent geometry. |
| Complete | BumpMesh texture catalog and face exclusion | The texture picker shows pictures for 101 upstream presets. Native picks and MCP references exclude selected CAD faces. The Windows checks preserve a planar wall and a rounded fillet while other faces retain relief. |
| In progress | Desktop workflow | Broader input, cancellation, and version qualification remain. |
| Planned | Print-resolution mesh transfer | Qualify a bounded binary read and write interface on a released SolidCraft build. Verify detailed output, retained placement, cancellation, and host-side rejection of invalid input. |
| Planned | Public release candidate | Geometry and performance fixtures pass, licensed assets and build provenance are documented, and installation, update and removal work on a clean Windows profile. |

## Prototype implementation

The command reads one visible top-level body through `model.mesh` and uses `timeline.add` to create the textured copy. It samples a periodic height field using planar, cylindrical, or triplanar projection. Top-face relief moves in positive Z, cylindrical relief moves radially in XY, and triplanar relief moves along the angle-weighted vertex normal. Shared midpoint indices keep refinement conforming at the boundary, and vertices shared with untextured faces stay fixed. A zero-height run copies the original mesh geometry. The projection, refinement and displacement are implemented in Rust with original procedural patterns.

The Rust toolchain, dependencies, and WIT declarations are pinned. The plugin grants access only to the native commands it uses, and the Wasm component has no WASI imports. The build remaps local source paths before packaging to keep user and workspace paths out of compiler strings.

`model.mesh` currently returns at most 8,192 distinct vertices and 16,384 triangles. The plugin boundary allows 1 MiB per command argument or result, so payload size can be reached below either triangle count. `timeline.add` is suitable for the bounded prototype. Publish its actual range after measurement. [Mesh input and runtime limits](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugin-runtime.md)

### Windows verification

- The SolidCraft 0.53.0 CLI harness verified 694 triangles, 297 raised vertices, and 0.4995 mm of peak relief on a synthetic 20 × 15 × 8 mm plate with a 0.5 mm request. It also checked the pinned boundary, consistent winding, open edges, unchanged source, zero depth, negative-depth rejection, undo, redo, and save/reopen with an empty plugin directory. Both selected-body STL and 3MF exports matched the mesh triangle count.
- The Windows desktop app installed the ZIP and ran the ribbon command on a 20 × 16 × 8 mm plate with the default settings. Viewport preview left the design untouched. Applying produced a 2,684-triangle mesh with a top height of 8.25 mm. Undo and redo affected only the textured copy.
- A separate clean Windows desktop profile previewed cylindrical rounded bumps in the native command form. The preview left the cylinder untouched, and Run baked the 10,880-triangle wrap with both caps preserved.
- The Windows CLI applied carbon twill, staggered bricks, rounded bumps, and diamond knurl on a 20 × 15 × 8 mm plate, a 12 mm diameter cylinder, and a 14 mm diameter sphere. All 12 outputs passed closed-edge, winding, unchanged-source and selected-body 3MF checks. The cylindrical test checked radial displacement in all four quadrants with fixed caps. The sphere test checked outward relief in all eight octants.
- The outline experiment added rounded bumps to all four side walls and all four 3 mm corner fillets of a 22 × 16 × 10 mm box. The CLI verified a closed 6,432-triangle mesh and 0.3498 mm peak relief from a 0.35 mm request, with fixed caps and an unchanged source body. The desktop app previewed and applied the wrap in a clean profile and verified undo and redo.
- Eight Rust tests cover the original flat workflow, invalid or over-budget geometry, pattern tiling, cylindrical seam continuity and cap preservation, and triplanar side and top coverage with a fixed base. All CAD fixtures are generated locally.

## Desktop workflow and printable geometry

- The host-drawn form includes body, pattern, projection, spacing, relief height, and resolution. Measure latency and investigate lower-resolution previews and cancellable background apply for dense results. Qualify how an ordinary preview and a long job share the same parameters. [SolidCraft preview and long jobs](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#preview)
- Validate finite coordinates, indices, winding, closedness, seam behavior, and geometry near thin walls. Report the resulting triangle count and refusals in the UI. Add increasingly demanding fixtures for a flat plate, curved body, hollow body, sharp corner, partial mask, tiny relief, and placed assembly occurrence. Test the exported models in a supported slicer as part of release qualification.
- Face exclusion uses native viewport picks and bounded ray queries against the source body. The plugin refuses cases where the ray hits disagree or cannot resolve a triangle. Expand coverage to trimmed, split and closely spaced faces. When preview is enabled, Apply verifies that the preview matches the current input revision and settings. Future edits to the source require an explicit reapply. Saved results are ordinary baked mesh bodies and keep working when the plugin is removed.
- Start with a few owned procedural patterns. Custom heightmaps and texture assets require a scoped file import, input-size and decode limits, and documented redistribution rights. Keep credentials and network access outside the runtime. Preserve native UI accessibility and resource limits while expanding resolution.

## Upstream work

### BumpMesh engine integration

The build compiles upstream JavaScript to QuickJS bytecode in a local WebAssembly instance using Javy’s plugin API. The packaged runtime embeds that bytecode. Dedicated bindings carry commands and validation requests, while stderr carries only diagnostics. The runtime and its private in-memory streams share a single core WebAssembly memory. The final component imports only SolidCraft’s command, type, and control interfaces. The native form supplies the selected body, bundled heightmap, projection, tile spacing, amplitude, mesh resolution, and cap mask. Its generated body enters the normal feature history and exporters.

#### Windows reference workflow

SolidCraft 0.53.0 ran plugin `0.4.0-engine.1` in an isolated Windows profile with a copy of the three-shape design. Each native preview left the document unchanged. Each bake added one undoable mesh, and redo restored that exact mesh. The three source bodies retained their geometry. The native STL and 3MF exporters wrote only the selected baked body. All six files matched the baked triangle counts and passed finite-coordinate, degenerate-face, winding, and closed-edge checks.

| Shape | Pattern and projection | Spacing / requested relief | Preview / bake | Triangles | Peak relief |
| --- | --- | ---: | ---: | ---: | ---: |
| 22 × 16 × 10 mm box with 3 mm corner radii | Roof Tiles, Outline wrap | 9.5 / 0.70 mm | 2.47 / 4.63 s | 8,488 | 0.7000 mm |
| 14 mm diameter × 12 mm cylinder | Twill, Cylindrical | 8.0 / 0.35 mm | 0.53 / 1.08 s | 4,436 | 0.3489 mm |
| 14 mm diameter sphere | Twill, Triplanar | 8.0 / 0.35 mm | 0.41 / 0.88 s | 2,932 | 0.3492 mm |

The form requested 1.1 mm for each bake. The viewport preview used a 1.6 mm resolution floor. These timings are one desktop run per shape. Bake timings include the native Run action and polling for the baked body. Keep Caps was enabled for the box and cylinder. The relief covered all four box walls and rounded corners, all four cylinder quadrants, and all eight sphere octants.

#### Rounded box at 0.9 mm

In `0.4.0-engine.1`, the native desktop preview worked at the 0.9 mm setting using its 1.6 mm resolution floor. The full bake exhausted the 35 billion-unit WebAssembly fuel allowance and rolled back cleanly. The same component completed the Windows CLI bake and exported a closed 3MF with a 37 billion-unit allowance in a temporary manifest. It used 36,365,984,253 fuel units, compared with 22,280,515,756 at 1.1 mm. Both tests used the same 96 MiB memory limit and 12 s deadline.

An instrumented run at the stock allowance finished the BumpMesh geometry pipeline with 34.23 billion units consumed and then exhausted its remaining fuel while packing the indexed mesh, before the call to `timeline.add`. With more fuel, the first subdivision reached 18,916 intermediate triangles and the final baked mesh had 14,074 triangles and 7,039 vertices. The input reply was 16,949 bytes and the final upload was 407,375 bytes, within the 1 MiB command limit. Final mesh counts were within the prototype’s 16,384-triangle and 8,192-vertex caps.

In `0.4.0-engine.2`, the adapter writes flat vertex and triangle buffers directly and checks edge winding in a packed array. The build also optimizes the linked WebAssembly with the pinned Binaryen tool. The 0.9 mm fixture used 34,342,299,491 fuel units on the Windows CLI, leaving 657,700,509 units of the original allowance. It baked the same 14,074 triangles and 7,039 vertices. The SolidCraft Windows desktop passed preview, bake, undo, redo and selected-body STL and 3MF export. The 3MF model data matched the original high-fuel export byte for byte. The cylinder and sphere passed the same workflow at 1.1 mm and also matched their previous model data. The Windows harness includes the 0.9 mm rounded-box regression at the stock allowance.

Retain the host-owned binary mesh proposal and cancellable background work for larger print-resolution cases. A scoped heightmap picker, surface painting, layers, and stamp placement are separate native interaction work. Use matching BumpMesh presets and settings to qualify each interaction against upstream.

#### Texture placement and native agent access

Version `0.4.0-engine.3` adds Staggered Bricks and exposes the BumpMesh U/V offsets and rotation. The existing `spacing` argument still controls both dimensions by default. Enable `independent_spacing` to set the separate `spacing_v` field. On the rounded-box Windows fixture, a 0.9 mm Outline wrap with 9.5 × 5.75 mm tiles, offsets of 0.25 and −0.125 repeats, 90° rotation and 0.7 mm relief baked 14,074 triangles using the stock limits. The relief reached all four walls and their rounded corners. Preview, undo, redo, STL and 3MF passed. The harness verifies a geometry change for each placement control and rejects zero independent tile height before baking.

An installed and enabled plugin is advertised as `solidcraft-bumpmesh.apply-bumpmesh` through SolidCraft’s Assistant and MCP. A native MCP call connected to the Windows desktop produced exactly the same vertex coordinates and triangle indices as the form with the same settings. The command also ran in a headless MCP session. The Windows regression checks discovery, validation, baking and undo through that native tool. [SolidCraft plugin tool documentation](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#plugins-as-tools-for-agents)

#### Catalog and face exclusion

Version `0.5.0-catalog.1` builds the picker from the pinned BumpMesh catalog and ships all 101 gallery previews and their attribution index. The engine decodes the chosen heightmap on demand. SolidCraft renders the searchable gallery and the larger preview through its native image choices. [SolidCraft image choices](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#icons-and-pictures)

The host does not attach CAD-face ownership to `model.mesh` triangles. For selected face exclusions, the adapter casts from both sides of each triangle chord through `view.pick`, filters to the selected body, and requires a unique nearby face whose normal agrees with the triangle. BumpMesh applies those face weights before refining and displacing. Windows checks cover a planar wall and a curved fillet on the rounded box, with closed geometry and relief on their opposite surfaces. Custom freehand paint remains a separate interaction.

### SolidCraft host interface

Propose a general, versioned binary mesh capability with a small synthetic reproducer and benchmark. On input it should expose an immutable mesh snapshot in bounded chunks, with units, coordinate frame, source revision, and optional per-triangle face ownership. SolidCraft already writes per-triangle face tags in one 3MF format. Check whether its tessellator can supply the same ownership internally before adding another representation. [SolidCraft 3MF face tags](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/formats/3mf-face-tags.md)

On output, stream indexed positions and triangles into a host-owned staging object within the current plugin transaction. The host enforces counts, byte and memory budgets, valid indices and finite coordinates, and discards incomplete data on cancel, failure or a revision change. Commit once into a normal embedded mesh feature. Test undo, preview isolation, save/reopen, plugin removal, large inputs and malformed buffers. Keep the interface useful for other mesh-processing plugins and preserve the existing JSON command contract for small callers.

Open a narrowly scoped upstream issue with prototype measurements once the size limit is reproduced. Follow the project’s issue, draft PR and test workflow. Baked mesh output can ship independently of the upstream proposal for persistent plugin features and automatic rebuilds. [SolidCraft contribution guide](https://github.com/tangency-labs/solidcraft/blob/main/CONTRIBUTING.md) · [Plugin feature discussion](https://github.com/tangency-labs/solidcraft/issues/1221)

### CNC Kitchen BumpMesh

The experiment ports the existing BumpMesh outline tables and side mapping under AGPL-3.0-only. It pins the reference revision and runs its original JavaScript to generate fixture values. The plugin applies its own relief patterns and keeps the caps clear. Propose shared synthetic meshes, heightmaps, settings and expected results for projection, subdivision, displacement, and seam handling. Coordinate a public contribution with the maintainers and check asset redistribution terms before importing textures. Keep any host capability changes independent of the mapping implementation. [BumpMesh pipeline](https://github.com/CNCKitchen/stlTexturizer/blob/main/js/exportPipeline.js) · [BumpMesh licensing](https://github.com/CNCKitchen/stlTexturizer/blob/main/CONTRIBUTING.md)

## Release and maintenance

- Keep the blueprint, progress, and release decisions in this repository. Record the supported SolidCraft version and WIT contract for each plugin release. Test a pinned release build and check current upstream for compatibility. Changes to toolchains, geometry, or assets should repeat the relevant fixtures.
- Establish a measured reference workload for preview and apply. Test resource exhaustion and cancellation, and choose a supported mesh ceiling based on measured memory and elapsed time. Require representative print-ready output and clean recovery before choosing the first production version.
- Build the published ZIP from a tagged commit with pinned dependencies. Verify the archive using SolidCraft’s author tools and test installation and updates on a clean profile. Publish checksums, source, applicable notices, a compatibility table, a short user guide and a security contact alongside the artifact. Use the registry’s version and ZIP conventions if the project later publishes on GitHub. [SolidCraft packaging and release guide](https://docs.solidcraft.io/dev/plugins.html)
- Before a GitHub sync, review history, ref names, commit metadata, fixtures and unpacked artifacts using the [contribution rules](../CONTRIBUTING.md). Use a separate public-publish decision once the release candidate is ready.
