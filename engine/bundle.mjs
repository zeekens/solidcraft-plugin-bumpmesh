import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PNG } from 'pngjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const [output, packagePath] = process.argv.slice(2);
if (!output || !packagePath) throw new Error('Pass the JavaScript bundle path and plugin package directory.');
const assetFolder = new URL('../vendor/bumpmesh/catalog/', import.meta.url);
const textureCredits = new URL('catalog.json', assetFolder);
const { textures } = JSON.parse(readFileSync(textureCredits, 'utf8'));
const manifest = JSON.parse(readFileSync(new URL('../plugin/solidcraft-bumpmesh/plugin.json', import.meta.url), 'utf8'));
const textureSchema = manifest.runtime.entries[0].input_schema.properties.texture;
textureSchema.oneOf = textures.map(({ id, name }) => ({ const: id, title: name, 'x-solidcraft-image': `previews/${id}.png` }));
if (!textureSchema.oneOf.some(option => option.const === textureSchema.default)) throw new Error('The default texture is missing.');

const previews = join(packagePath, 'previews');
mkdirSync(previews, { recursive: true });
copyFileSync(textureCredits, join(packagePath, 'texture-credits.json'));
for (const { id } of textures) copyFileSync(new URL(`previews/${id}.png`, assetFolder), join(previews, `${id}.png`));
writeFileSync(join(packagePath, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);

// Select the packaged Mesh/Vector3 dependency and omit the browser CDN fallback.
const localComponents = {
  name: 'local-bumpmesh-components',
  setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)threeCompat\.js$/ }, () => ({ path: 'three', namespace: 'bumpmesh-local' }));
    builder.onResolve({ filter: /^bumpmesh:textures$/ }, () => ({ path: 'textures', namespace: 'bumpmesh-local' }));
    builder.onLoad({ filter: /.*/, namespace: 'bumpmesh-local' }, args => {
      if (args.path === 'three') {
        return { contents: "import { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 } from 'three'; export const THREE = { BufferAttribute, BufferGeometry, Float32BufferAttribute, Vector3 };", resolveDir: directory };
      }
      const heightmaps = Object.fromEntries(textures.map(({ id }) => {
        const { width, height, data } = PNG.sync.read(readFileSync(new URL(`heightmaps/${id}.png`, assetFolder)));
        const pixels = Buffer.alloc(width * height);
        for (let i = 0; i < pixels.length; i++) pixels[i] = data[4 * i];
        return [id, { width, height, pixels: pixels.toString('latin1') }];
      }));
      return { contents: `export default ${JSON.stringify(heightmaps)};` };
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
