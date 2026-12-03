// SPDX-License-Identifier: AGPL-3.0-only
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';

const upstream = process.argv[2];
if (!upstream) throw new Error('Pass the local BumpMesh source checkout.');
const revision = 'a2f8db6af96ecbec21e5861ccba673519f91b59e';
const output = new URL('../vendor/bumpmesh/catalog/', import.meta.url);
const readSource = path => execFileSync('git', ['--no-replace-objects', '-C', upstream, 'show', `${revision}:${path}`], { maxBuffer: 32 << 20 });
const entries = readSource('js/presetTextures.js').toString('utf8').match(/const IMAGE_PRESETS = \[([\s\S]*?)\n\];/)?.[1];
if (!entries) throw new Error('Could not read the pinned BumpMesh texture catalog.');

function convertToPng(data, filter = []) {
  return execFileSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', ...filter, '-frames:v', '1',
    '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'], { input: data, maxBuffer: 32 << 20 });
}

function heightmap(data, path) {
  const image = PNG.sync.read(path.endsWith('.png') ? data : convertToPng(data));
  const scale = Math.min(1, 128 / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const pixels = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    const sourceY = Math.floor((y + 0.5) * image.height / height);
    for (let x = 0; x < width; x++) {
      const sourceX = Math.floor((x + 0.5) * image.width / width);
      pixels[y * width + x] = image.data[(sourceY * image.width + sourceX) * 4];
    }
  }
  return PNG.sync.write({ width, height, data: pixels }, { inputColorType: 0, colorType: 0 });
}

const catalog = [...entries.matchAll(/^\s*\{\s*name: '([^']+)',\s*url: '(textures\/[^']+)',\s*thumb: '(textures\/thumbs\/[^']+)',\s*defaultScale: [\d.]+,\s*category: '([^']+)'(?:,\s*credit: '([^']+)')?(?:,\s*source: '([^']+)')?\s*\},?\s*$/gm)]
  .map(([, name, file, thumbnail, category, credit = 'bumpmesh', source]) => ({
    id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name, category, file, thumbnail, credit, source,
  }));
if (catalog.length !== 101 || new Set(catalog.map(texture => texture.id)).size !== catalog.length) {
  throw new Error('Unexpected preset count or duplicate texture identifiers in pinned upstream.');
}

for (const name of ['heightmaps', 'previews']) mkdirSync(new URL(`${name}/`, output), { recursive: true });
for (const { id, file, thumbnail } of catalog) {
  writeFileSync(new URL(`heightmaps/${id}.png`, output), heightmap(readSource(file), file));
  const preview = convertToPng(readSource(thumbnail), ['-vf', 'scale=128:128:force_original_aspect_ratio=decrease']);
  writeFileSync(new URL(`previews/${id}.png`, output), preview);
}
writeFileSync(new URL('catalog.json', output), `${JSON.stringify({ revision, textures: catalog }, null, 2)}\n`);
