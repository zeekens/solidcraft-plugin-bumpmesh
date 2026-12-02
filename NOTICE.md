# Notices for the BumpMesh engine experiment

The combined plugin is distributed under GNU Affero General Public License version 3 only. See `LICENSE`. Its matching build source includes the JavaScript adapter, WebAssembly stream adapter, WIT definitions, pinned build dependencies, and BumpMesh source and heightmaps.

- BumpMesh mesh-processing code by CNCKitchen (Stefan Hermann) and contributors, copyright 2026, is included verbatim under `vendor/bumpmesh/js`, from [revision a2f8db6](https://github.com/CNCKitchen/stlTexturizer/tree/a2f8db6af96ecbec21e5861ccba673519f91b59e). The SolidCraft build adapter bundles local Three.js types in place of BumpMesh’s browser module resolver.
- The Twill and Roof Tiles presets come from BumpMesh’s processed versions of [ambientCG Fabric004](https://ambientcg.com/view?id=Fabric004) and [ambientCG RoofingTiles002](https://ambientcg.com/view?id=RoofingTiles002). Both assets use [CC0](https://docs.ambientcg.com/license/). The vendored PNG files retain the BumpMesh pixels, and the install bundle downsamples them to at most 128 pixels per axis.
- The Staggered Bricks heightmap is generated from this repository’s original Rust prototype pattern. Its source is `engine/staggered-bricks.mjs` and is licensed under AGPL-3.0-only.
- The component embeds [Javy 9.1.0](https://github.com/bytecodealliance/javy/tree/d9b6139ddaefe2be95cfd758c2a8e62fdd8de861), Apache-2.0 with the LLVM exception, and its [QuickJS runtime from rquickjs-sys 0.12.0](https://crates.io/crates/rquickjs-sys/0.12.0), MIT. Javy builds the local JavaScript engine with only SolidCraft command and cancellation imports. The Windows build uses the upstream Javy binary listed in the [tagged release](https://github.com/bytecodealliance/javy/releases/tag/v9.1.0).
- The bundle includes parts of [Three.js 0.170.0](https://github.com/mrdoob/three.js/tree/r170), MIT. Node build dependencies are pinned by `engine/package-lock.json`.
- SolidCraft WIT notices are included in `wit/licenses`. Javy, QuickJS and Three.js license copies are in `vendor/licenses` and accompany the plugin binary.

The source repository also retains the earlier Rust outline-wrap experiment for comparison. That port was modified for SolidCraft on 2026-12-02 and follows the same BumpMesh AGPL-3.0-only terms.
