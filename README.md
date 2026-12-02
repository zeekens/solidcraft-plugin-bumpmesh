# SolidCraft BumpMesh Plugin

An independent project to bring physical surface texturing into SolidCraft. The planned **Apply Surface Texture** command will take a selected body, preview a displacement pattern, and create a printable mesh inside the current design. The plugin will run locally using SolidCraft’s WebAssembly runtime. SolidCraft will handle STL and 3MF export.

**Status** Planning. A small Windows host experiment verified that a plugin can read a body mesh and insert a precomputed textured mesh as a native timeline feature. Computing the texture in the plugin and qualifying the viewport experience are the first implementation tasks.

- [Development plan](docs/development-plan.md) tracks milestones, design decisions, and release gates.
- [Contributing](CONTRIBUTING.md) explains how to keep fixtures, commits, and release materials suitable for public distribution.

This project is independent of SolidCraft and CNC Kitchen. [SolidCraft](https://github.com/tangency-labs/solidcraft) · [BumpMesh](https://github.com/CNCKitchen/stlTexturizer)
