import { copyFileSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { PNG } from 'pngjs';

const directory = fileURLToPath(new URL('.', import.meta.url));
const [output, packagePath] = process.argv.slice(2);
if (!output || !packagePath) throw new Error('Pass the JavaScript bundle path and plugin package directory.');
const assetFolder = new URL('../vendor/bumpmesh/catalog/', import.meta.url);
const textureCredits = new URL('catalog.json', assetFolder);
const credits = readFileSync(textureCredits, 'utf8').replaceAll('\r\n', '\n');
const { textures } = JSON.parse(credits);
if (!Array.isArray(textures) || !textures.length || textures.some(item =>
  typeof item?.id !== 'string' || !item.id || /[^a-z0-9-]/.test(item.id))) {
  throw new Error('Invalid BumpMesh catalog texture ID.');
}
if (new Set(textures.map(({ id }) => id)).size !== textures.length) {
  throw new Error('Duplicate BumpMesh catalog texture ID.');
}

function insideDirectory(folder, path) {
  const resolved = realpathSync(path);
  const location = relative(folder, resolved);
  if (!location || isAbsolute(location) || location === '..' || location.startsWith(`..${sep}`)) {
    throw new Error('BumpMesh asset resolves outside its directory.');
  }
  return resolved;
}

const catalogRoot = realpathSync(assetFolder);
const previewRoot = insideDirectory(catalogRoot, new URL('previews/', assetFolder));
const heightmapRoot = insideDirectory(catalogRoot, new URL('heightmaps/', assetFolder));
const sources = textures.map(({ id }) => ({
  id, preview: insideDirectory(previewRoot, join(previewRoot, `${id}.png`)),
  heightmap: insideDirectory(heightmapRoot, join(heightmapRoot, `${id}.png`)),
}));
const manifest = JSON.parse(readFileSync(new URL('../plugin/solidcraft-bumpmesh/plugin.json', import.meta.url), 'utf8'));
const textureSchema = manifest.runtime.entries[0].input_schema.properties.texture;
textureSchema.oneOf = textures.map(({ id, name }) => ({ const: id, title: name, 'x-solidcraft-image': `previews/${id}.png` }));
if (!textureSchema.oneOf.some(option => option.const === textureSchema.default)) throw new Error('The default texture is missing.');

const previews = join(packagePath, 'previews');
mkdirSync(previews, { recursive: true });
writeFileSync(join(packagePath, 'texture-credits.json'), credits);
for (const { id, preview } of sources) copyFileSync(preview, join(previews, `${id}.png`));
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
      const heightmaps = Object.fromEntries(sources.map(({ id, heightmap }) => {
        const { width, height, data } = PNG.sync.read(readFileSync(heightmap));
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
