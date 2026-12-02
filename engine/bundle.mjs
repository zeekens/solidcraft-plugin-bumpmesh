import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PNG } from 'pngjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const output = process.argv[2];
if (!output) throw new Error('Pass the output JavaScript bundle path');

// Select the packaged Mesh/Vector3 dependency and omit the browser CDN fallback.
const localComponents = {
  name: 'local-bumpmesh-components',
  setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)threeCompat\.js$/ }, () => ({ path: 'three', namespace: 'bumpmesh-local' }));
    builder.onResolve({ filter: /^bumpmesh-texture:/ }, args => ({ path: args.path.split(':')[1], namespace: 'bumpmesh-local' }));
    builder.onLoad({ filter: /.*/, namespace: 'bumpmesh-local' }, args => {
      if (args.path === 'three') {
        return { contents: "import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'; export const THREE = { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 };", resolveDir: directory };
      }
      if (!['twill.png', 'roofTiles.png'].includes(args.path)) throw new Error('Unknown bundled heightmap');
      const source = PNG.sync.read(readFileSync(new URL(`../vendor/bumpmesh/textures/${args.path}`, import.meta.url)));
      const width = Math.min(128, source.width);
      const height = Math.min(128, source.height);
      const pixels = [];
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const sx = Math.floor((x + 0.5) * source.width / width);
          const sy = Math.floor((y + 0.5) * source.height / height);
          const i = 4 * (sy * source.width + sx);
          pixels.push(...source.data.subarray(i, i + 4));
        }
      }
      return { contents: `export default { width: ${width}, height: ${height}, data: new Uint8ClampedArray([${pixels.join(',')}]) };` };
    });
  },
};

await build({
  entryPoints: [fileURLToPath(new URL('run.mjs', import.meta.url))],
  outfile: output,
  bundle: true,
  format: 'iife',
  platform: 'neutral',
  minify: true,
  legalComments: 'eof',
  plugins: [localComponents],
});
