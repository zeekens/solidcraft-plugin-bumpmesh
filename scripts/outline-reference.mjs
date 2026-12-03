import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const revision = 'a2f8db6af96ecbec21e5861ccba673519f91b59e';
const checkout = process.argv[2];
if (!checkout) throw new Error(`Pass a BumpMesh checkout containing ${revision}`);

async function loadReference() {
  const snapshot = mkdtempSync(join(tmpdir(), 'bumpmesh-reference-'));
  const written = [];
  const write = (name, contents) => {
    const path = join(snapshot, name);
    writeFileSync(path, contents);
    written.push(path);
  };
  try {
    write('package.json', '{"type":"module"}');
    for (const name of ['meshIndex.js', 'outlineWrap.js', 'mapping.js']) {
      write(name, execFileSync('git', ['--no-replace-objects', '-C', checkout, 'show', `${revision}:js/${name}`]));
    }
    const load = name => import(pathToFileURL(join(snapshot, name)));
    return { ...await load('outlineWrap.js'), ...await load('mapping.js') };
  } finally {
    for (const path of written) unlinkSync(path);
    rmdirSync(snapshot);
  }
}
const { buildOutlineWrap, computeUV, MODE_OUTLINE_WRAP } = await loadReference();

// Drafted rounded rectangle around the local Z axis. A single fixture exercises
// straight sections, the seam, corner arcs, and interpolation of changing lengths.
const center = [7, -3];
const lowZ = 2;
const highZ = 12;
const ring = (z) => {
  const radius = 3 + (z - lowZ) * 0.1;
  return [[8, 5], [-8, 5], [-8, -5], [8, -5]].flatMap(([x, y], quarter) =>
    Array.from({ length: 5 }, (_, i) => {
      const angle = (quarter + i / 4) * Math.PI / 2;
      return [center[0] + x + radius * Math.cos(angle), center[1] + y + radius * Math.sin(angle), z];
    }));
};
const bottom = ring(lowZ);
const top = ring(highZ);
const size = bottom.length;
const vertices = [...bottom, ...top, [...center, lowZ], [...center, highZ]];
const faces = bottom.flatMap((_, i) => {
  const j = (i + 1) % size;
  return [[i, j, j + size], [i, j + size, i + size], [2 * size, j, i], [2 * size + 1, i + size, j + size]];
});
const positions = faces.flatMap(face => face.flatMap(i => vertices[i]));
const outlineWrap = buildOutlineWrap(positions);
const bounds = {
  min: { x: -5, y: -12, z: lowZ },
  max: { x: 19, y: 6, z: highZ },
  size: { x: 24, y: 18, z: highZ - lowZ },
  center: { x: center[0], y: center[1], z: (lowZ + highZ) / 2 },
};
const spacing = 9.5;
const settings = { scaleU: spacing, scaleV: spacing, offsetU: 0, offsetV: 0, rotation: 0, outlineWrap };
const output = [
  '# Synthetic fixture generated with scripts/outline-reference.mjs and pinned BumpMesh JavaScript.',
  `meta ${outlineWrap.meanLength} ${spacing}`,
  ...vertices.map(v => `v ${v.join(' ')}`),
  ...faces.map(f => `f ${f.join(' ')}`),
];
for (const z of [2.05, 4.87, 11.92]) {
  const outline = ring(z);
  const ordinary = outline.map((a, i) => a.map((v, axis) => (v + outline[(i + 1) % size][axis]) / 2));
  const seam = [-0.0001, 0.0001].map(offset => [center[0] + offset, center[1] - 8 - (z - lowZ) * 0.1, z]);
  for (const [x, y, z] of [...ordinary, ...seam]) {
    const sideNormal = { x: 0, y: -1, z: 0 };
    const { u, v } = computeUV({ x, y, z }, sideNormal, MODE_OUTLINE_WRAP, settings, bounds);
    output.push(`uv ${x} ${y} ${z} ${u} ${v}`);
  }
}
process.stdout.write(`${output.join('\n')}\n`);
