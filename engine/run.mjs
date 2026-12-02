// SPDX-License-Identifier: AGPL-3.0-only
import { runExportPipeline } from '../vendor/bumpmesh/js/exportPipeline.js';
import { buildOutlineWrap, OUTLINE_CUT_STEP_MM } from '../vendor/bumpmesh/js/outlineWrap.js';
import { MODE_OUTLINE_WRAP } from '../vendor/bumpmesh/js/mapping.js';
import { QuantizedPointMap } from '../vendor/bumpmesh/js/meshIndex.js';
import twill from 'bumpmesh-texture:twill.png';
import roofTiles from 'bumpmesh-texture:roofTiles.png';

// Pipeline yields are only scheduling hints. The SolidCraft guest uses its
// own bounded job, and the engine has neither a real clock nor a timer service.
globalThis.setTimeout = callback => callback();
globalThis.performance = { now: () => 0 };

const presets = { twill, 'roof-tiles': roofTiles };
const maxTriangles = 16_384;
const maxVertices = 8_192;

function boundsOf(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const point of positions) {
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
  }
  const xyz = ([x, y, z]) => ({ x, y, z });
  return {
    min: xyz(min), max: xyz(max),
    center: xyz(min.map((v, i) => (v + max[i]) / 2)),
    size: xyz(min.map((v, i) => max[i] - v)),
  };
}

function packMesh(soup) {
  if (soup.length < 36 || soup.length % 9 || soup.length / 9 > maxTriangles) {
    throw new Error('The result exceeds the SolidCraft triangle budget. Use a coarser mesh resolution.');
  }
  const positions = [];
  const triangles = [];
  const map = new QuantizedPointMap(1e6, Math.min(maxVertices, soup.length / 3));
  for (let i = 0; i < soup.length; i += 9) {
    const face = [];
    for (let j = i; j < i + 9; j += 3) {
      const x = soup[j], y = soup[j + 1], z = soup[j + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('BumpMesh produced a non-finite vertex.');
      face.push(map.getOrSet(x, y, z, positions.length));
      if (map.inserted) positions.push([x, y, z]);
    }
    if (new Set(face).size !== 3) throw new Error('BumpMesh produced a collapsed face. Reduce the relief height.');
    triangles.push(face);
  }
  if (positions.length > maxVertices) throw new Error('The result exceeds the SolidCraft vertex budget. Use a coarser mesh resolution.');
  return { positions, triangles };
}

async function texture(request) {
  const { mesh, options } = request;
  const image = presets[options.texture];
  if (!image) throw new Error('Choose a bundled BumpMesh texture.');
  const bounds = boundsOf(mesh.positions);
  const positions = new Float32Array(mesh.triangles.length * 9);
  let at = 0;
  for (const face of mesh.triangles) {
    for (const index of face) {
      positions.set(mesh.positions[index], at);
      at += 3;
    }
  }
  const settings = {
    mappingMode: options.mapping,
    scaleU: options.spacing,
    scaleV: options.spacing,
    amplitude: options.depth,
    offsetU: 0, offsetV: 0, rotation: 0,
    refineLength: options.resolution, maxTriangles,
    bottomAngleLimit: options.keep_caps ? 15 : 0,
    topAngleLimit: options.keep_caps ? 15 : 0,
    mappingBlend: 1, seamBandWidth: 0.5, blendNormalSmoothing: 8,
    capAngle: 20, boundaryFalloff: 0.5, boundaryFalloffCurve: 'ease',
    snapSeamlessWrap: true, smoothBottom: false,
    harvestFlatFaces: false, harvestTol: 0.005, preserveUntextured: true,
    regularizeEnabled: true, regularizeSecondPassMul: 1.1,
  };
  if (settings.mappingMode === MODE_OUTLINE_WRAP) {
    if (bounds.size.z / OUTLINE_CUT_STEP_MM > 512) throw new Error('This prototype supports up to 256 mm of height for outline wrap.');
    settings.outlineWrap = buildOutlineWrap(positions);
  }
  const result = await runExportPipeline({
    bounds, positions, mode: 'export', imageData: image, imgWidth: image.width, imgHeight: image.height,
    settings, regularizeOpts: {
      aspectThreshold: 5, slack: 3, aggressiveSlack: 8, extremeSliverAspect: 8,
      maxNormalDeltaCos: Math.cos(15 * Math.PI / 180), aggressiveNormalDeltaCos: Math.cos(25 * Math.PI / 180), preserveExcluded: true,
    },
  });
  if (result.safetyCapHit || result.lockedOverBudget) throw new Error('BumpMesh reached its mesh budget. Use a coarser mesh resolution.');
  return packMesh(result.positions);
}

function readText(fd) {
  const buffer = new Uint8Array(32768);
  const parts = [];
  let length = 0;
  for (let count; (count = Javy.IO.readSync(fd, buffer)) > 0;) {
    length += count;
    if (length > 1024 * 1024) throw new Error('SolidCraft’s reply exceeded the transfer limit.');
    parts.push(buffer.slice(0, count));
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return new TextDecoder().decode(bytes);
}

function host(command, params) {
  const encoder = new TextEncoder();
  const name = encoder.encode(command);
  const args = encoder.encode(JSON.stringify(params));
  if (args.length > 1024 * 1024) throw new Error('The mesh exceeds SolidCraft’s transfer limit. Use a coarser mesh resolution.');
  const packet = new Uint8Array(8 + name.length + args.length);
  const header = new DataView(packet.buffer);
  header.setUint32(0, 0x514d4200, true);
  header.setUint32(4, name.length, true);
  packet.set(name, 8);
  packet.set(args, 8 + name.length);
  if (Javy.IO.writeSync(2, packet) !== packet.length) throw new Error(`Could not send ${command} to SolidCraft.`);
  const message = readText(0);
  if (!message) throw new Error(`SolidCraft did not reply to ${command}.`);
  const reply = message.slice(1);
  if (message.charCodeAt(0)) throw new Error(reply || `SolidCraft could not complete ${command}.`);
  return JSON.parse(reply);
}

const projections = new Map([
  ['planar-xy', 0], ['planar-xz', 1], ['planar-yz', 2], ['cylindrical', 3],
  ['spherical', 4], ['triplanar', 5], ['box', 6], ['outline-wrap', MODE_OUTLINE_WRAP],
]);

function assertClosed(mesh) {
  const { positions, triangles } = mesh;
  if (!positions.length || !triangles.length || positions.length > maxVertices || triangles.length > maxTriangles) {
    throw new Error('Select one closed mesh within SolidCraft’s mesh budget.');
  }
  const edges = new Map();
  for (const [a, b, c] of triangles) {
    if ([a, b, c].some(i => !Number.isInteger(i) || i < 0 || i >= positions.length) || a === b || b === c || c === a) {
      throw new Error('The mesh contains an invalid triangle.');
    }
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      const key = Math.min(x, y) * maxVertices + Math.max(x, y);
      const direction = x < y ? 1 : -1;
      const previous = edges.get(key);
      if (previous === undefined) edges.set(key, direction);
      else if (previous === -direction) edges.set(key, 0);
      else throw new Error('The mesh has an inconsistent or non-manifold edge.');
    }
  }
  if (Array.from(edges.values()).some(Boolean)) throw new Error('The mesh has an open edge.');
}

async function apply(parameters) {
  const {
    body, projection = 'outline-wrap', texture: preset = 'twill', spacing = 8, depth = 0.25,
    resolution = 1.1, keep_caps = true,
  } = parameters;
  const pick = body?.[0];
  if (body?.length !== 1 || pick.type !== 'body' || typeof pick.name !== 'string' || !pick.name.trim()) {
    throw new Error('Select exactly one body.');
  }
  const mapping = projections.get(projection);
  if (mapping === undefined || !Object.hasOwn(presets, preset) || typeof keep_caps !== 'boolean') {
    throw new Error('Choose a BumpMesh projection and bundled heightmap.');
  }
  if (![spacing, depth, resolution].every(Number.isFinite) || spacing <= 0 || depth < 0 || resolution < 0.25) {
    throw new Error('Use positive spacing, nonnegative relief and at least 0.25 mm mesh resolution.');
  }
  const inspectOptions = { bodies: true, measure: false, timeline: false, sketch_counts: false };
  const before = host('document.inspect', inspectOptions);
  const matching = before.bodies.filter(candidate => candidate.name === pick.name);
  if (matching.length !== 1 || !matching[0].visible) throw new Error('Select one visible body with an unambiguous name.');
  const source = host('model.mesh', { body: pick.name });
  if (source.component !== 0 || source.frame !== 'component-local-mm') throw new Error('Select a top-level body.');
  assertClosed(source);
  const { preview } = host('plugin.preview', {});
  const options = { texture: preset, mapping, spacing, depth, resolution: preview ? Math.max(1.6, resolution) : resolution, keep_caps };
  const mesh = depth === 0 ? source : await texture({ mesh: source, options });
  assertClosed(mesh);
  const base = `Textured ${pick.name}`;
  const names = new Set(before.bodies.map(item => item.name));
  let name = base;
  for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`;
  const added = host('timeline.add', { feature: {
    type: 'mesh_import', component: 0, name, body_names: [name], file: 'Generated by BumpMesh',
    meshes: [{ name, positions: mesh.positions.flat(), triangles: mesh.triangles.flat() }],
  }});
  if (added.error) throw new Error(added.error);
  const after = host('document.inspect', inspectOptions);
  const outputs = after.bodies.filter(item => item.feature === added.feature);
  if (outputs.length !== 1) throw new Error('SolidCraft did not create exactly one textured body.');
  return { feature: added.feature, name: outputs[0].name, vertices: mesh.positions.length, triangles: mesh.triangles.length, preview };
}

function send(fd, text) {
  const bytes = new TextEncoder().encode(text);
  for (let offset = 0; offset < bytes.length;) {
    const written = Javy.IO.writeSync(fd, bytes.subarray(offset, Math.min(offset + 32768, bytes.length)));
    if (written <= 0) throw new Error('Could not write the BumpMesh result.');
    offset += written;
  }
}

async function main() {
  try {
    const input = JSON.parse(readText(0));
    send(1, JSON.stringify(await apply(input)));
  } catch (error) {
    send(2, String(error.message || error).slice(0, 1000));
  }
}

main();
