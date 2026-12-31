// SPDX-License-Identifier: AGPL-3.0-only
import { runExportPipeline } from '../vendor/bumpmesh/js/exportPipeline.js';
import { applyDisplacement } from '../vendor/bumpmesh/js/displacement.js';
import { collapseNeedleEdges, remapPipelineInput } from '../vendor/bumpmesh/js/meshRepair.js';
import { THREE } from '../vendor/bumpmesh/js/threeCompat.js';
import { refineMask } from './refine.mjs';
import { buildOutlineWrap, OUTLINE_CUT_STEP_MM } from '../vendor/bumpmesh/js/outlineWrap.js';
import { MODE_OUTLINE_WRAP } from '../vendor/bumpmesh/js/mapping.js';
import presets from 'bumpmesh:textures';
import { addCapFaceWeights, buildFaceMask, sourceTolerance, validateFacePicks } from './face-mask.mjs';

// Pipeline yields are only scheduling hints. The SolidCraft guest uses its
// own bounded job, and the engine has neither a real clock nor a timer service.
globalThis.setTimeout = callback => callback();
globalThis.performance = { now: () => 0 };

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
    min: xyz(min),
    size: xyz(min.map((v, i) => max[i] - v)),
  };
}

function packMesh(soup, cornerIds) {
  if (soup.length < 36 || soup.length % 9 || soup.length / 9 > maxTriangles) {
    throw new Error('The result exceeds the SolidCraft triangle budget. Use a coarser mesh resolution.');
  }
  // Write flat buffers in the same order as the first occurrence of each vertex.
  const positions = [];
  const triangles = new Array(soup.length / 3);
  const vertices = new Map();
  // Repeated corners normally have identical coordinates. Treat the original
  // ID as a hint only: displacement may split a vertex or weld different IDs.
  const cached = cornerIds && new Uint16Array(maxVertices);
  let vertexCount = 0;
  for (let i = 0, corner = 0; i < soup.length; i += 3, corner++) {
    const x = soup[i], y = soup[i + 1], z = soup[i + 2];
    if (cached) {
      const previous = cached[cornerIds[corner]] - 1;
      if (previous >= 0 && positions[3 * previous] === x &&
          positions[3 * previous + 1] === y && positions[3 * previous + 2] === z) {
        triangles[corner] = previous;
        continue;
      }
    }
    // The engine supplies Float32 positions, so a finite triple has a finite JS sum.
    if (!Number.isFinite(x + y + z)) throw new Error('BumpMesh produced a non-finite vertex.');
    const qx = Math.round(x * 1e6), qy = Math.round(y * 1e6), qz = Math.round(z * 1e6);
    // Two code units per axis keep typical grid keys exact and fixed length.
    // Keep an exact textual key for coordinates outside the signed 32-bit grid.
    const key = (qx | 0) === qx && (qy | 0) === qy && (qz | 0) === qz
      ? String.fromCharCode(qx, qx >>> 16, qy, qy >>> 16, qz, qz >>> 16)
      : `wide:${qx},${qy},${qz}`;
    let vertex = vertices.get(key);
    if (vertex === undefined) {
      if (vertexCount === maxVertices) throw new Error('The result exceeds the SolidCraft vertex budget. Use a coarser mesh resolution.');
      vertex = vertexCount++;
      vertices.set(key, vertex);
      positions.push(x, y, z);
    }
    if (cached) cached[cornerIds[corner]] = vertex + 1;
    triangles[corner] = vertex;
  }
  return { positions, triangles };
}

async function texture(request) {
  const { mesh, sourceTriangles, options, faceWeights } = request;
  const { width, height, pixels } = presets[options.texture];
  // BumpMesh samples only the red channel. Decode the chosen map once per run.
  const data = new Uint8Array(4 * pixels.length);
  for (let i = 0; i < pixels.length; i++) data[4 * i] = pixels.charCodeAt(i);
  // Keep the projection frame relative to the body, while CAD picks continue
  // using the original world coordinates. Restore placement after Float32 work.
  const { min, size } = boundsOf(mesh.positions);
  const origin = [min.x, min.y, min.z];
  const bounds = {
    min: { x: 0, y: 0, z: 0 }, max: size, size,
    center: { x: size.x / 2, y: size.y / 2, z: size.z / 2 },
  };
  const positions = new Float32Array(mesh.triangles.length * 9);
  let at = 0;
  for (const face of mesh.triangles) {
    for (const index of face) {
      const point = mesh.positions[index];
      for (let axis = 0; axis < 3; axis++) positions[at++] = point[axis] - origin[axis];
    }
  }
  const settings = {
    mappingMode: options.mapping,
    scaleU: options.spacingU,
    scaleV: options.spacingV,
    amplitude: options.depth,
    offsetU: options.offsetU, offsetV: options.offsetV, rotation: options.rotation,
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
    try {
      settings.outlineWrap = buildOutlineWrap(positions);
    } catch (error) {
      if (!/^(?:At z = .*the outline wrap cannot |No cut of the part across Z )/.test(error.message)) throw error;
      throw new Error(`${error.message} Choose Cylindrical projection to texture this body.`);
    }
  }
  // Explicit CAD exclusions define a fixed boundary just like an inclusion.
  // Refine inside the output budget instead of building a dense intermediate
  // mesh and decimating it. Apply automatic caps before remapping face IDs.
  if (faceWeights) {
    addCapFaceWeights(positions, faceWeights, settings);
    const needles = collapseNeedleEdges(positions, options.resolution);
    const input = needles ? remapPipelineInput({ faceWeights }, needles.positions, needles.keep) : { positions, faceWeights };
    const packed = packMesh(input.positions, needles ? null : sourceTriangles);
    assertClosed(packed.positions.length / 3, packed.triangles);
    const refined = refineMask(packed, input.faceWeights, options.resolution, maxVertices, maxTriangles);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(refined.positions, 3));
    geometry.setAttribute('excludeWeight', new THREE.BufferAttribute(refined.faceWeights, 1));
    geometry.computeVertexNormals();
    const vectors = {};
    for (const [key, { x, y, z }] of Object.entries(bounds)) vectors[key] = new THREE.Vector3(x, y, z);
    const displaced = applyDisplacement(geometry, { data }, width, height, settings, vectors);
    const output = displaced.attributes.position.array;
    if (!output.some((value, i) => value !== refined.positions[i])) {
      throw new Error('No relief on the selected surfaces. Try a finer resolution or a larger region.');
    }
    return { ...packMesh(output, packed.triangles), origin, limited: refined.limited };
  }
  const result = await runExportPipeline({
    bounds, positions, faceWeights: addCapFaceWeights(positions, faceWeights, settings),
    mode: 'export', imageData: { data }, imgWidth: width, imgHeight: height,
    settings, regularizeOpts: {
      aspectThreshold: 5, slack: 3, aggressiveSlack: 8, extremeSliverAspect: 8,
      maxNormalDeltaCos: Math.cos(15 * Math.PI / 180), aggressiveNormalDeltaCos: Math.cos(25 * Math.PI / 180), preserveExcluded: true,
    },
  });
  if (result.safetyCapHit || result.lockedOverBudget) throw new Error('BumpMesh reached its mesh budget. Use a coarser mesh resolution.');
  return { ...packMesh(result.positions), origin };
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
  const packet = new Uint8Array(4 + name.length + args.length);
  new DataView(packet.buffer).setUint32(0, name.length, true);
  packet.set(name, 4);
  packet.set(args, 4 + name.length);
  if (bumpmeshCommand(packet) !== 0) throw new Error(`Could not send ${command} to SolidCraft.`);
  const message = readText(0);
  if (!message) throw new Error(`SolidCraft did not reply to ${command}.`);
  const reply = message.slice(1);
  if (message.charCodeAt(0)) throw new Error(reply || `SolidCraft could not complete ${command}.`);
  return JSON.parse(reply);
}

function assertNoIntersections(positions, triangles) {
  // The linked Rust validator uses the same sandbox fuel, without routing
  // vertices through a host command or doing geometry arithmetic in QuickJS.
  const indexStart = 16 + positions.length * 8;
  const packet = new Uint8Array(indexStart + triangles.length * 4);
  new Uint32Array(packet.buffer, 0, 4).set([0, positions.length / 3, triangles.length / 3, 0]);
  new Float64Array(packet.buffer, 16, positions.length).set(positions);
  new Uint32Array(packet.buffer, indexStart).set(triangles);
  const verdict = new Uint8Array(1);
  if (bumpmeshValidate(packet) !== 0 || Javy.IO.readSync(0, verdict) !== 1) {
    throw new Error('Could not complete the mesh intersection check.');
  }
  if (verdict[0] === 1) throw new Error('The result contains intersecting surfaces. Reduce the relief height or change the texture coverage.');
  if (verdict[0] === 2) throw new Error('Could not complete the intersection check within its budget. Use a coarser mesh resolution.');
  if (verdict[0] !== 0) throw new Error('The mesh contains a degenerate triangle.');
}

function faceQuery(bodies) {
  // Each ray can return one hit per visible world body. Leave room for the
  // echoed ray, JSON escaping, and placement metadata before sending a batch.
  const bytesPerRay = bodies.reduce((bytes, body) =>
    body.visible ? bytes + 768 + 12 * body.name.length : bytes, 0);
  const batchSize = Math.min(256, Math.floor(512 * 1024 / bytesPerRay));
  let calls = 0;
  function pick(rays) {
    if (batchSize < 1 || calls + Math.ceil(rays.length / batchSize) > 248) {
      throw new Error('Too many visible bodies for CAD face matching. Hide other bodies and try again.');
    }
    const hits = [];
    for (let start = 0; start < rays.length; start += batchSize) {
      const batch = host('view.pick', { rays: rays.slice(start, start + batchSize), all: true });
      calls++;
      hits.push(...batch.hits);
    }
    return { hits };
  }
  return { maxRays: batchSize, pick };
}

const projections = new Map([
  ['planar-xy', 0], ['planar-xz', 1], ['planar-yz', 2], ['cylindrical', 3],
  ['spherical', 4], ['triplanar', 5], ['box', 6], ['outline-wrap', MODE_OUTLINE_WRAP],
]);

function assertClosed(vertexCount, triangles) {
  if (!vertexCount || !triangles.length || vertexCount > maxVertices || triangles.length / 3 > maxTriangles) {
    throw new Error('Select one closed mesh within SolidCraft’s mesh budget.');
  }
  const edges = new Uint32Array(triangles.length);
  for (let i = 0; i < triangles.length; i += 3) {
    const a = triangles[i], b = triangles[i + 1], c = triangles[i + 2];
    if (a === b || b === c || c === a) throw new Error('The mesh contains a collapsed face.');
    let from = c;
    for (let j = i; j < i + 3; j++) {
      const to = triangles[j];
      // The mesh budget bounds the undirected pair to 26 bits. The low bit records winding.
      edges[j] = from < to ? (from * maxVertices + to) * 2 : (to * maxVertices + from) * 2 + 1;
      from = to;
    }
  }
  edges.sort();
  let previousPair = -1;
  for (let i = 0; i < edges.length; i += 2) {
    const first = edges[i], second = edges[i + 1];
    const pair = first >>> 1;
    if (second === undefined || pair !== (second >>> 1)) throw new Error('The mesh has an open edge.');
    if (first === second || pair === previousPair) throw new Error('The mesh has an inconsistent or non-manifold edge.');
    previousPair = pair;
  }
}

async function apply(parameters) {
  const {
    body, projection = 'outline-wrap', texture: preset = 'twill', spacing = 8, depth = 0.25,
    resolution = 1.1, keep_caps = true, independent_spacing = false, spacing_v = 8,
    offset_u = 0, offset_v = 0, rotation = 0, exclude_faces = [], include_faces = [],
    coverage = 'whole-body', fill_angle = 20,
  } = parameters;
  const pick = Array.isArray(body) && body.length === 1 ? body[0] : null;
  if (pick?.type !== 'body' || typeof pick.name !== 'string' || !pick.name.trim()) {
    throw new Error('Select exactly one body.');
  }
  validateFacePicks(exclude_faces, pick.name, 'excluded faces');
  if (!['whole-body', 'selected-surfaces', 'connected-fill'].includes(coverage)) throw new Error('Choose a texture coverage mode.');
  if (coverage !== 'whole-body') {
    validateFacePicks(include_faces, pick.name, 'surfaces to texture');
    if (!include_faces.length) throw new Error('Pick at least one surface to texture.');
  }
  if (coverage === 'connected-fill' && (!Number.isFinite(fill_angle) || fill_angle < 0 || fill_angle > 180)) {
    throw new Error('Use a fill angle between 0 and 180 degrees.');
  }
  const mapping = projections.get(projection);
  if (mapping === undefined || !Object.hasOwn(presets, preset) || typeof keep_caps !== 'boolean') {
    throw new Error('Choose a BumpMesh projection and bundled heightmap.');
  }
  if (![spacing, depth, resolution].every(Number.isFinite) || spacing <= 0 || depth < 0 || resolution < 0.25) {
    throw new Error('Use positive spacing, nonnegative relief and at least 0.25 mm mesh resolution.');
  }
  if (typeof independent_spacing !== 'boolean' ||
      (independent_spacing && (!Number.isFinite(spacing_v) || spacing_v <= 0))) {
    throw new Error('Use a positive tile height when independent tile height is enabled.');
  }
  if (![offset_u, offset_v, rotation].every(Number.isFinite)) {
    throw new Error('Use finite numbers for tile offsets and rotation.');
  }
  const inspectOptions = { bodies: true, measure: false, timeline: false, sketch_counts: false };
  const before = host('document.inspect', inspectOptions);
  const matching = before.bodies.filter(candidate => candidate.name === pick.name);
  if (matching.length !== 1 || !matching[0].visible) throw new Error('Select one visible body with an unambiguous name.');
  const source = host('model.mesh', { body: pick.name, tolerance: sourceTolerance });
  if (source.component !== 0 || source.frame !== 'component-local-mm') throw new Error('Select a top-level body.');
  const sourceVertexCount = source.positions.length;
  const sourceTriangles = source.triangles.flat();
  if (sourceTriangles.some(i => !Number.isInteger(i) || i < 0 || i >= sourceVertexCount)) {
    throw new Error('The mesh contains an invalid triangle.');
  }
  assertClosed(sourceVertexCount, sourceTriangles);
  const { preview } = host('plugin.preview', {});
  const options = {
    texture: preset, mapping, depth, coverage, resolution: preview ? Math.max(1.6, resolution) : resolution,
    keep_caps: coverage === 'whole-body' && keep_caps,
    spacingU: spacing, spacingV: independent_spacing ? spacing_v : spacing,
    offsetU: offset_u, offsetV: offset_v, rotation: rotation % 360,
  };
  // Zero depth copies the original positions, but supplied CAD references
  // must still belong to this body.
  const mask = { coverage, picks: include_faces, excludedPicks: exclude_faces, angle: fill_angle, depth };
  const faceWeights = coverage !== 'whole-body' || exclude_faces.length
    ? buildFaceMask(source, mask, faceQuery(before.bodies)) : null;
  const mesh = depth === 0
    ? { positions: source.positions.flat(), triangles: sourceTriangles }
    : await texture({ mesh: source, sourceTriangles, options, faceWeights });
  const vertexCount = mesh.positions.length / 3;
  if (depth !== 0) assertClosed(vertexCount, mesh.triangles);
  if (!preview) assertNoIntersections(mesh.positions, mesh.triangles);
  if (mesh.origin) {
    for (let index = 0; index < mesh.positions.length; index++) mesh.positions[index] += mesh.origin[index % 3];
  }
  const base = `Textured ${pick.name}`;
  const names = new Set(before.bodies.map(item => item.name));
  let name = base;
  for (let suffix = 2; names.has(name); suffix++) name = `${base} ${suffix}`;
  // The resolved body color includes imported 3MF colors and explicit overrides.
  // Store it on the mesh so preview, baking and undo use a single feature.
  const { color } = host('appearance.list', { body: pick.name }).body;
  const output = { name, positions: mesh.positions, triangles: mesh.triangles };
  if (color != null) {
    if (!Array.isArray(color) || color.length !== 3 ||
        !color.every(c => Number.isFinite(c) && c >= 0 && c <= 1)) {
      throw new Error('SolidCraft returned an invalid body color.');
    }
    output.color = color;
  }
  const added = host('timeline.add', { feature: {
    type: 'mesh_import', component: 0, name: mesh.limited ? `${name} (mesh limit reached)` : name,
    body_names: [name], file: 'Generated by BumpMesh',
    meshes: [output],
  }});
  if (added.error) throw new Error(added.error);
  const after = host('document.inspect', inspectOptions);
  const outputs = after.bodies.filter(item => item.feature === added.feature);
  if (outputs.length !== 1) throw new Error('SolidCraft did not create exactly one textured body.');
  return { feature: added.feature, name: outputs[0].name, vertices: vertexCount, triangles: mesh.triangles.length / 3, preview,
    ...(mesh.limited ? { resolution_limited: true } : {}) };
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
