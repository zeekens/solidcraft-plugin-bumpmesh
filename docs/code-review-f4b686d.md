# SolidCraft BumpMesh repository review

This review covers `f4b686dfccaf56b866f62caa27a32545e21ad676`, plugin `0.6.0-surfaces.2`, and its BumpMesh dependency pinned to `a2f8db6af96ecbec21e5861ccba673519f91b59e`. Separate reviews covered security and packaging, SolidCraft’s host and MCP contracts, and the BumpMesh adapter and geometry. Paths and line numbers refer to the reviewed commit.

P1 is a release blocker for print integrity. P2 findings affect supported workflows or their output. P3 findings concern safeguards or maintenance with lower immediate impact.

## Security and packaging

### P2 · Unrelated visible bodies can exhaust the CAD face-mask transfer budget

[engine/face-mask.mjs, lines 42–65](../engine/face-mask.mjs#L42) and [engine/run.mjs, lines 229–233](../engine/run.mjs#L229)

Each batch can send 256 rays through `view.pick` with `all: true`. SolidCraft intersects and serializes hits from the whole visible scene. The guest filters to the chosen body only after transfer. The host checks the 1 MiB reply limit after serialization, and time inside the native command is outside the guest compute deadline. [SolidCraft plugin contract](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md)

In isolated 0.54.1 tests, 256 rays across one synthetic box returned 33,251 bytes. The same ray count across 13 boxes returned 434,779 bytes. A separate native plugin test on a 22 × 16 × 10 mm rounded box baked its top alone with 2,226 triangles. Adding 24 enclosing visible boxes made the request fail with `plugin limit exceeded: command result size`, with no change to the selected part.

Prefer triangle-to-face ownership from SolidCraft, or a target-body ray query that returns compact hit data. On current hosts, choose smaller batches before issuing the queries. Once a reply exceeds the limit, SolidCraft records a failure for the entire invocation. The user can isolate the body and retry in a fresh invocation. [SolidCraft host error handling](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/crates/craft-plugin-wasm/src/native.rs#L410-L414) · [Invocation result check](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/crates/craft-plugin-wasm/src/native.rs#L1307-L1312)

### P3 · Host-command replies accumulate guest memory until the invocation ends

[engine/streams.wat, lines 59–97](../engine/streams.wat#L59)

The final Wasm lowers `commands.run` using `cabi_realloc`. The lowerer allocates returned strings in guest memory. The stream adapter copies the selected reply into its reusable buffer and leaves the original string allocated. Compound error variants can contain an additional allocated string. These allocations accumulate across face-mask batches under the 96 MiB guest limit. This finding comes from inspecting the compiled component and allocator contract. The tests did not measure an out-of-memory failure. [WebAssembly Canonical ABI](https://github.com/WebAssembly/component-model/blob/main/design/mvp/CanonicalABI.md)

Use generated bindings that release these values, or release every owned returned string after using the verified allocator contract. Exercise many bounded successful and failing host calls in a memory regression test.

### P3 · Release builds do not verify native tool identity or final imports

[scripts/build.ps1, lines 12–16 and 38–52](../scripts/build.ps1#L12)

The build launches native executables resolved through `PATH` or a caller-supplied path. Javy reports its own version, `wasm-tools` is never version-checked, and neither executable is authenticated by the build. Both publishers provide release artifact digests. The final validation confirms component structure but does not check the intended import allowlist. The component built during this review contained only the declared SolidCraft imports. [Javy release](https://github.com/bytecodealliance/javy/releases/tag/v9.1.0) · [wasm-tools release](https://github.com/bytecodealliance/wasm-tools/releases/tag/v1.263.0)

Verify pinned native tool hashes before starting them, use a clean unprivileged release environment, and compare the final Wasm interfaces with the approved import list before publishing.

### P3 · Catalog IDs reach filesystem paths before validation

[engine/bundle.mjs, lines 12–21 and 34–36](../engine/bundle.mjs#L12) and [scripts/build.ps1, lines 55–62](../scripts/build.ps1#L55)

The bundler interpolates the catalog ID into paths when reading heightmaps and copying previews. The PowerShell archive step applies the slug rule only after those operations. The checked-in IDs and the IDs produced by the importer satisfy the rule. A malformed catalog edit can resolve a path outside the intended asset directories before the later check refuses the package. This is a static build-input finding.

Validate the full set of IDs and their uniqueness before touching any asset paths. Check the resolved paths stay inside the intended directories and retain the archive check.

## BumpMesh integration

### P1 · Baking can silently create intersecting surfaces in a narrow slot

[engine/run.mjs, lines 98–106 and 151–175](../engine/run.mjs#L98) and [the mesh commit, lines 234–245](../engine/run.mjs#L234)

BumpMesh’s result is packed and checked for two oppositely wound faces per edge. An edge-closed mesh can still intersect itself. The plugin then commits that mesh with SolidCraft’s normal success status.

On SolidCraft 0.54.1, a 10.25 × 10 × 5 mm synthetic U-shaped mesh used Twill, Planar YZ, 6 mm tiles, 0.25 mm relief, 0.75 mm resolution, and smooth caps. The slot removed X = 5–5.25 mm and Y = 4–10 mm through the full Z height. The source had 44 triangles and zero intersections. The bake reported success and had 4,686 triangles with zero bad edges, while BumpMesh’s diagnostic reported 524 intersecting triangle pairs. An independent cross-section measured −0.187 mm signed clearance between the slot walls, compared with +0.25 mm before baking. In the CLI, `file.export_3mf` exported all 4,686 triangles and returned no warning. The relief is 5% of the smallest overall dimension, so a warning based on the bounding box alone misses this case. [Pinned BumpMesh mesh diagnostics](https://github.com/CNCKitchen/stlTexturizer/blob/a2f8db6af96ecbec21e5861ccba673519f91b59e/js/meshValidation.js#L378)

Add a bounded intersection check before committing a bake, with a specific message to lower relief or change the coverage when surfaces cross. Report an interrupted or budget-limited check as inconclusive. Use the narrow slot as a regression and test both diagnosed and inconclusive results against the stock Wasm budget.

### P2 · The default Outline wrap stops on concave outlines that upstream can texture

[engine/run.mjs, lines 94–97](../engine/run.mjs#L94)

The wrapper passes outline-table errors back to SolidCraft without applying upstream’s fallback. A closed 12 × 16 × 4 mm C-shaped bracket failed with the default Outline wrap because its bounding-box center was outside the section. Switching the same request to Cylindrical succeeded with 3,028 triangles. Pinned BumpMesh catches this unsupported outline condition, uses Cylindrical, and tells the user about the change. [Pinned upstream outline handling](https://github.com/CNCKitchen/stlTexturizer/blob/a2f8db6af96ecbec21e5861ccba673519f91b59e/js/main.js#L5944)

Handle expected unsupported outlines with a visible fallback, or name the alternative projection in a specific error if the host cannot surface a fallback message consistently. Preserve direct reporting for unrelated errors and budget exhaustion. Add a concave fixture to the current Windows suite.

### P3 · The reference generator can label modified source as the pinned upstream revision

[scripts/outline-reference.mjs, lines 5–12 and 45–46](../scripts/outline-reference.mjs#L5)

The generator verifies the upstream checkout’s `HEAD` and imports the current working-tree modules. A clean checkout reproduced the committed fixture. An isolated checkout at the same commit with a local UV mapping change produced different fixture values under the same provenance label. The current vendored JavaScript matches the pin.

Read from Git objects at the pinned revision or export those objects into a temporary snapshot before importing. Run the fixture-generation and source comparison checks when changing the BumpMesh pin.

## SolidCraft integration

### P2 · SolidCraft 0.53.0 can silently ignore the cap setting

[plugin.json, lines 196–203](../plugin/solidcraft-bumpmesh/plugin.json#L196) and [engine/run.mjs, lines 178–184 and 224–227](../engine/run.mjs#L178)

The minimum supported host drops `keep_caps` when the caller omits its visibility controller, `coverage`. The guest then defaults to whole-body coverage and keeps the caps smooth, even when the caller explicitly set `keep_caps: false`. Calls written before the coverage control was added can silently change geometry.

The final ZIP ran on the 0.53.0 Windows CLI through `plugin.run`. On a 22 × 16 × 10 mm box with Brick, Planar XY, 0.5 mm relief, and 1.3 mm resolution, the Z bounds stayed at `[0, 10]` with `keep_caps: false`. Adding the otherwise default `coverage: "whole-body"` produced approximately `[-0.46127, 10.46127]`. Both calls produced cap relief on 0.54.1. [SolidCraft 0.53.0 conditional fields](https://github.com/tangency-labs/solidcraft/blob/v0.53.0/docs/plugins.md#conditional-fields)

Keep the field visible when the coverage controller is missing, or normalize the inputs before host filtering. Verify omission and an explicit whole-body value give identical geometry on the advertised minimum host.

### P2 · Large world coordinates can erase relief or distort the mesh

[engine/run.mjs, lines 64–76 and 234–245](../engine/run.mjs#L64)

The adapter passes absolute coordinates into a `Float32Array` before running BumpMesh. Small relief and small geometric details can fall below the float precision at distant origins. The result is inserted without restoring a local transform that could preserve those details.

On SolidCraft 0.54.1 a 22 × 16 × 10 mm box used Brick, Planar XY, 0.02 mm relief, a 1.3 mm resolution, and `keep_caps: false`. With the box at the origin the relative Z bounds were about `[-0.01845, 10.01845]`. Translating the same body to Z = 1,000,000 mm returned success with relative bounds exactly `[0, 10]`. Both bakes produced 6,432 triangles. The pinned upstream application centers the source before processing. [Pinned BumpMesh source preparation](https://github.com/CNCKitchen/stlTexturizer/blob/a2f8db6af96ecbec21e5861ccba673519f91b59e/js/main.js#L3661)

Process the geometry near its own origin, then restore its placement in double precision after displacement and welding. Compare the returned geometry for an original and a translated copy, including cases with phase-sensitive projection.

### P2 · Exact surface selection trusts the face index when the supplied point disagrees

[engine/face-mask.mjs, lines 8–15 and 162–173](../engine/face-mask.mjs#L8) and [engine/run.mjs, lines 189–193 and 229–233](../engine/run.mjs#L189)

`Selected surfaces` and `Exclude faces` reduce references to face indices. If a native automation call includes a stale or inconsistent point, the plugin can texture the wrong region or leave the wrong face smooth. Connected fill already checks this consistency for the same reference shape.

On SolidCraft 0.54.1, a request with the top face’s index and a point from the left wall baked the top by about 0.46 mm and kept the left wall smooth. Connected fill rejected that same reference.

Validate the point against the named face whenever a point is provided. Preserve the documented index-only form for clients that look up face indices immediately before their call. Cover both inclusion and exclusion with stale-reference tests and document the host design-revision precondition where available.

## Verification

- Built the package in a clean worktree using the locked Node dependencies. SolidCraft 0.54.1 accepted the ZIP.
- Passed the current `scripts/test-windows.ps1` suite on SolidCraft 0.53.0 and 0.54.1. It covers the stock-budget 0.9 mm bake, all projections, normal mask and placement behavior, native MCP bake and undo, save/reopen, STL, and 3MF. The suite does not compare the effect of `keep_caps: false` with explicit and omitted coverage.
- `cargo test --locked` passed all nine tests for the earlier Rust prototype. The current installable guest is built through `scripts/build.ps1` and needs the separate Windows suite for runtime coverage.
- Compared all 11 vendored JavaScript modules directly with the pinned BumpMesh tree. They matched after line-ending normalization. The catalog declared the same pin and contained 101 distinct texture IDs.
- Inspected the packaged Wasm imports and manifest. They allow SolidCraft types, commands, and cancellation, with no filesystem or network grants. A scoped history scan covered 14 reachable commits and 310 unique blobs. It returned no hits for the credential and private-path patterns checked. The 204 PNG blobs contained no text or EXIF chunks.
- The targeted cases above use synthetic parts and isolated Windows CLI sessions. The repository has no checked-in Actions workflow to run those checks automatically.

## Remediation in 0.6.0-surfaces.3

- The bake checks triangle intersections and coplanar overlaps before committing. An exhausted check leaves the design unchanged. The Windows desktop rejected the 0.25 mm slot relief and exported a closed 3MF after reducing relief to 0.03 mm. The existing 0.9 mm rounded-box regression still passes at the original 35-billion fuel limit.
- The Windows harness reproduces the crowded scene, keeps cap settings consistent when coverage is omitted, compares translated relief and topology, and verifies rejection of inconsistent face references even across a 0.04 mm wall. Unsupported concave outlines now name Cylindrical as an alternative.
- The command adapter reuses a bounded reply workspace. The build authenticates its Javy and wasm-tools executables, checks the final import allowlist, and validates catalog IDs and paths before reading or copying assets. The reference generator and texture importer read the pinned Git objects with replacement refs disabled.
