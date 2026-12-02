# Notices for the outline-wrap prototype

This experiment distributes the combined plugin under GNU Affero General Public License version 3 only. See `LICENSE`. The matching source includes the Rust guest, WIT definitions, Cargo lockfile, and build and test scripts.

The outline mapping is a Rust modification of BumpMesh code by CNCKitchen (Stefan Hermann) and contributors, copyright 2026. Its source is [`js/outlineWrap.js`](https://github.com/CNCKitchen/stlTexturizer/blob/a2f8db6af96ecbec21e5861ccba673519f91b59e/js/outlineWrap.js) and the side branch of [`js/mapping.js`](https://github.com/CNCKitchen/stlTexturizer/blob/a2f8db6af96ecbec21e5861ccba673519f91b59e/js/mapping.js). The port was modified for SolidCraft on 2026-12-02. It accepts SolidCraft indexed meshes, bounds the cross-section work, and uses the plugin's own procedural patterns, angle-weighted displacement, and smooth cap mask.

SolidCraft WIT notices are included in `wit/licenses` and accompany the plugin binary. SolidCraft and BumpMesh are maintained by their respective upstream projects.
