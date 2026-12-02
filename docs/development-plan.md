# Native SolidCraft Surface Texture Plugin Development Plan

## Product and baseline

Build an installable SolidCraft command named **Apply Surface Texture**. Use the existing ribbon, selection controls, and viewport. The user selects a body, chooses a pattern, sets its scale and depth in millimetres, and applies the result as a separate printable mesh. The source body stays editable. Applying the texture is one undoable operation. Normal SolidCraft export writes the textured body to STL or 3MF. The plugin runs entirely in SolidCraft’s sandbox with no account, browser, companion process, or credentials.

The first supported host will be a qualified Windows x64 SolidCraft build, using 0.53.0 for the initial prototype. A headless test on that build passed an already displaced, 2,966-triangle mesh through a small WebAssembly command plugin. The plugin read the source body mesh and inserted a new native mesh feature. Undo, redo, save, reopen without the plugin, and selected-body 3MF export worked. The experiment used precomputed displacement and did not verify viewport preview. Two JavaScript component toolchains tested on Windows did not produce a usable guest for this build. Start with Rust compiled to a single-memory WebAssembly component. [SolidCraft 0.53.0 runtime](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugin-runtime.md) · [Plugin author guide](https://docs.solidcraft.io/dev/plugins.html)

## Milestones

| State | Milestone | Exit evidence |
| --- | --- | --- |
| Complete | Repository bootstrap | Ignore rules precede the plan in history. The plan records the host experiment and release boundaries. |
| Next | Native Rust prototype | The plugin reads a synthetic solid, computes visible displacement in Wasm, and inserts a native mesh. Verify numeric displacement, closed geometry, undo, redo, save, and reopen. |
| Planned | Desktop workflow | Real Windows installation, selection, coarse preview, apply, cancel, configuration, and selected-body export all work through SolidCraft’s UI. |
| Planned | Print-resolution mesh transfer | Qualify a bounded binary read and write interface on a released SolidCraft build. Verify detailed output, retained placement, cancellation, and host-side rejection of invalid input. |
| Planned | Public release candidate | Geometry and performance fixtures pass, licensed assets and build provenance are documented, and installation, update and removal work on a clean Windows profile. |

## Native prototype

1. Create a minimal Rust command component and manifest, pin the matching SolidCraft WIT and build tools, and add a documented local `plugin check` and `plugin test --require-cases` workflow. Compile with no WASI imports. Request only the native commands and capabilities the component uses.
2. Read the selected body through `model.mesh`. Use indexed positions and component-local millimetres. Begin with a single top-level body. Reject unsupported placement or ambiguous identity with a clear message. Use `timeline.add` with an embedded native mesh for the prototype output.
3. Generate one deterministic procedural pattern. Subdivide to a bounded resolution and displace shared vertices along a consistently defined normal. Establish measurable displacement on a flat fixture and conformity at the boundary with an untextured region. Use a zero-height control and verify closedness, valid triangle indices, consistent winding and absence of degenerate triangles.
4. Commit the textured result as a separate mesh. Preserve the source body, document units, placement, and undo semantics. Run export and reopen tests without loading the plugin. Fail cleanly if the input, estimated work, or serialized output exceeds a host limit. Test cancellation and stale design changes before advertising either behavior.

`model.mesh` currently returns at most 8,192 distinct vertices and 16,384 triangles. The plugin boundary allows 1 MiB per command argument or result, so payload size can be reached below either triangle count. `timeline.add` is suitable for the bounded prototype. Publish its actual range after measurement. [Mesh input and runtime limits](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugin-runtime.md)

## Desktop workflow and printable geometry

- Use a host-drawn command form with a body picker, pattern, scale, depth, and a resolution setting. Start with procedural patterns and one qualified mapping mode. Use low-resolution viewport previews and measure latency. For dense results, let the user start a cancellable background apply. Qualify how an ordinary preview and a long job share the same parameters before promising this UX. [SolidCraft preview and long jobs](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#preview)
- Validate finite coordinates, indices, winding, closedness, seam behavior, and geometry near thin walls. Report the resulting triangle count and refusals in the UI. Add increasingly demanding fixtures for a flat plate, curved body, hollow body, sharp corner, partial mask, tiny relief, and placed assembly occurrence. Test the exported models in a supported slicer as part of release qualification.
- Only enable face picks after a fixture proves that selection references map to the correct tessellated triangles, including across splits and at shared boundaries. When preview is enabled, Apply verifies that the preview matches the current input revision and settings. Future edits to the source require an explicit reapply. Saved results are ordinary baked mesh bodies and keep working when the plugin is removed.
- Start with a few owned procedural patterns. Custom heightmaps and texture assets require a scoped file import, input-size and decode limits, and documented redistribution rights. Keep credentials and network access outside the runtime. Preserve native UI accessibility and resource limits while expanding resolution.

## Upstream work

### SolidCraft host interface

Propose a general, versioned binary mesh capability with a small synthetic reproducer and benchmark. On input it should expose an immutable mesh snapshot in bounded chunks, with units, coordinate frame, source revision, and optional per-triangle face ownership. SolidCraft already writes per-triangle face tags in one 3MF format. Check whether its tessellator can supply the same ownership internally before adding another representation. [SolidCraft 3MF face tags](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/formats/3mf-face-tags.md)

On output, stream indexed positions and triangles into a host-owned staging object within the current plugin transaction. The host enforces counts, byte and memory budgets, valid indices and finite coordinates, and discards incomplete data on cancel, failure or a revision change. Commit once into a normal embedded mesh feature. Test undo, preview isolation, save/reopen, plugin removal, large inputs and malformed buffers. Keep the interface useful for other mesh-processing plugins and preserve the existing JSON command contract for small callers.

Open a narrowly scoped upstream issue with prototype measurements once the size limit is reproduced. Follow the project’s issue, draft PR and test workflow. Baked mesh output can ship independently of the upstream proposal for persistent plugin features and automatic rebuilds. [SolidCraft contribution guide](https://github.com/tangency-labs/solidcraft/blob/main/CONTRIBUTING.md) · [Plugin feature discussion](https://github.com/tangency-labs/solidcraft/issues/1221)

### CNC Kitchen BumpMesh

Propose shared synthetic meshes, heightmaps, settings and expected results for projection, subdivision, displacement, and seam handling. Establish the contribution boundary with the maintainers before porting code or redistributing any of their texture assets. Pin a reference upstream revision for comparisons, and re-run fixtures when that reference changes. Keep the SolidCraft host patch free of BumpMesh implementation code. Determine the release license from the actual source and asset provenance before publishing. [BumpMesh pipeline](https://github.com/CNCKitchen/stlTexturizer/blob/main/js/exportPipeline.js) · [BumpMesh licensing](https://github.com/CNCKitchen/stlTexturizer/blob/main/CONTRIBUTING.md)

## Release and maintenance

- Keep the blueprint, progress, and release decisions in this repository. Record the supported SolidCraft version and WIT contract for each plugin release. Test a pinned release build and check current upstream for compatibility. Changes to toolchains, geometry, or assets should repeat the relevant fixtures.
- Establish a measured reference workload for preview and apply. Test resource exhaustion and cancellation, and choose a supported mesh ceiling based on measured memory and elapsed time. Require representative print-ready output and clean recovery before choosing the first production version.
- Build the published ZIP from a tagged commit with pinned dependencies. Verify the archive using SolidCraft’s author tools and test installation and updates on a clean profile. Publish checksums, source, applicable notices, a compatibility table, a short user guide and a security contact alongside the artifact. Use the registry’s version and ZIP conventions if the project later publishes on GitHub. [SolidCraft packaging and release guide](https://docs.solidcraft.io/dev/plugins.html)
- Before a GitHub sync, review history, ref names, commit metadata, fixtures and unpacked artifacts using the [contribution rules](../CONTRIBUTING.md). Use a separate public-publish decision once the release candidate is ready.
