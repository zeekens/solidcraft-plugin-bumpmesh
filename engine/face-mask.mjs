// SPDX-License-Identifier: AGPL-3.0-only

export const sourceTolerance = 0.05;
const hitTolerance = 1.1 * sourceTolerance;
const rayOffset = 1.3 * sourceTolerance;
const triangleBatch = 128;

export function validateFacePicks(picks, bodyName, label) {
  if (!Array.isArray(picks) || picks.length > 128) throw new Error(`Pick up to 128 faces in ${label}.`);
  for (const pick of picks) {
    if (pick?.type !== 'face' || pick.body !== bodyName || !Number.isSafeInteger(pick.index) || pick.index < 0) {
      throw new Error(`Pick ${label} on the body selected for texturing.`);
    }
  }
}

function triangleFrame(positions, [a, b, c]) {
  const p = positions[a], q = positions[b], r = positions[c];
  const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
  const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  if (!length) throw new Error('A degenerate source triangle prevents reliable surface selection.');
  return {
    center: p.map((coord, axis) => (coord + q[axis] + r[axis]) / 3),
    normal: [nx / length, ny / length, nz / length],
  };
}

function matchingFace({ center, normal }, forward, reverse, body) {
  let face;
  for (const hit of [...forward, ...reverse]) {
    if (hit.body !== body || !Number.isSafeInteger(hit.face) || hit.face < 0) continue;
    const [x, y, z] = hit.point;
    const distance = Math.hypot(x - center[0], y - center[1], z - center[2]);
    const facing = hit.normal[0] * normal[0] + hit.normal[1] * normal[1] + hit.normal[2] * normal[2];
    if (distance > hitTolerance || facing < 0.7) continue;
    if (face !== undefined && face !== hit.face) return;
    face = hit.face;
  }
  return face;
}

function faceHits(frames, body, pickRays) {
  const rays = [];
  for (const { center, normal } of frames) {
    // Cast from both sides of the chord. A valid hit must be close to the chord
    // and face the same way, so an opposite wall cannot claim the triangle.
    for (const sign of [1, -1]) {
      rays.push({ origin: center.map((coord, axis) => coord + sign * rayOffset * normal[axis]), dir: normal.map(n => -sign * n) });
    }
  }
  const { hits } = pickRays(rays);
  return frames.map((frame, index) => matchingFace(frame, hits[2 * index], hits[2 * index + 1], body));
}

function assignCadFaces(mesh, requested, pickRays) {
  const { positions, triangles, body } = mesh;
  const assigned = new Uint32Array(triangles.length);
  const outstanding = new Set(requested);
  for (let start = 0; start < triangles.length; start += triangleBatch) {
    const frames = triangles.slice(start, start + triangleBatch).map(triangle => triangleFrame(positions, triangle));
    const hits = faceHits(frames, body, pickRays);
    for (let i = 0; i < frames.length; i++) {
      const face = hits[i];
      if (face === undefined) throw new Error('SolidCraft could not match the mesh to its CAD faces reliably. Use Connected fill or clear the CAD face picks.');
      assigned[start + i] = face;
      outstanding.delete(face);
    }
  }
  if (outstanding.size) throw new Error('A selected CAD face is missing from this body. Pick the face again.');
  return assigned;
}

const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];

function distanceSquared(point, corners, normal) {
  // The orthogonal projection is inside when the point is to the left of
  // every oriented edge. Otherwise the closest point lies on an edge.
  let inside = true;
  let closestEdge = Infinity;
  for (let i = 0; i < 3; i++) {
    const from = corners[i];
    const side = sub(corners[(i + 1) % 3], from);
    const delta = sub(point, from);
    if (dot(cross(side, delta), normal) < 0) inside = false;
    const along = Math.max(0, Math.min(1, dot(delta, side) / dot(side, side)));
    const offset = delta.map((value, axis) => value - along * side[axis]);
    closestEdge = Math.min(closestEdge, dot(offset, offset));
  }
  return inside ? dot(sub(point, corners[0]), normal) ** 2 : closestEdge;
}

// SolidCraft's viewport ray can end on a display chord (body diagonal / 1000).
// model.mesh uses a different, fixed tolerance. Allow the display error only
// for the pick, never for assigning a triangle to a CAD face.
function pickTolerance(positions) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (const p of positions) {
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], p[i]);
      max[i] = Math.max(max[i], p[i]);
    }
  }
  const diagonal = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
  return Math.max(hitTolerance, Math.min(0.25, 1.1 * diagonal / 1000));
}

function exactPointMatches({ point, index }, normal, body, pickRays, tolerance) {
  // The actual picked face can be closer than this face's tessellation,
  // particularly across a thin wall. Compare native hits at the pick point.
  const rays = [];
  for (const offset of [1e-4, Math.max(rayOffset, tolerance * 1.2)]) {
    for (const sign of [-1, 1]) {
      rays.push({ origin: point.map((value, axis) => value + sign * offset * normal[axis]), dir: normal.map(n => -sign * n) });
    }
  }
  let nearest = Infinity, expected = Infinity;
  for (const ray of pickRays(rays).hits) {
    for (const hit of ray) {
      if (hit.body !== body || !Number.isSafeInteger(hit.face)) continue;
      const distance = Math.hypot(hit.point[0] - point[0], hit.point[1] - point[1], hit.point[2] - point[2]);
      nearest = Math.min(nearest, distance);
      if (hit.face === index) expected = Math.min(expected, distance);
    }
  }
  // Equal-distance faces are possible along a shared CAD edge.
  return expected <= tolerance && expected <= nearest + 1e-7;
}

class PickError extends Error {}

function seedTriangle(pick, { body, positions, triangles }, frames, ownership, pickRays, tolerance) {
  const { point } = pick;
  if (!Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite)) {
    throw new PickError('Pick a point inside each surface to fill.');
  }
  const candidates = [];
  const limit = tolerance ** 2;
  for (let index = 0; index < triangles.length; index++) {
    const [a, b, c] = triangles[index].map(vertex => positions[vertex]);
    if (point.some((value, axis) => value < Math.min(a[axis], b[axis], c[axis]) - tolerance ||
        value > Math.max(a[axis], b[axis], c[axis]) + tolerance)) continue;
    const normal = frames?.[index].normal ?? triangleFrame(positions, triangles[index]).normal;
    const distance = distanceSquared(point, [a, b, c], normal);
    if (distance <= limit) candidates.push({ index, distance });
  }
  if (!candidates.length) throw new PickError('The fill point no longer lies on the selected body. Pick the surface again.');
  candidates.sort((a, b) => a.distance - b.distance);
  // CAD chords can lie behind a nearer neighboring triangle on a thin part.
  // Check the face reference before committing to a seed. Imported meshes use
  // one face index across all their triangles and still resolve by proximity.
  for (let start = 0; start < candidates.length; start += triangleBatch) {
    const batch = candidates.slice(start, start + triangleBatch);
    const faces = ownership ? batch.map(({ index }) => ownership[index]) : faceHits(batch.map(({ index }) => frames[index]), body, pickRays);
    const found = faces.indexOf(pick.index);
    if (found >= 0) {
      const index = batch[found].index;
      const normal = frames?.[index].normal ?? triangleFrame(positions, triangles[index]).normal;
      if (exactPointMatches(pick, normal, body, pickRays, tolerance)) return index;
      break;
    }
  }
  throw new PickError('The fill point does not match the selected face. Pick the surface again.');
}

function floodConnected(mesh, picks, angle, blocked, ownership, pickRays, tolerance) {
  const { positions, triangles } = mesh;
  const frames = triangles.map(triangle => triangleFrame(positions, triangle));
  const minDot = Math.cos(angle * Math.PI / 180) - 1e-12;
  const neighbors = Array.from({ length: triangles.length }, () => []);
  const edges = new Map();
  for (let index = 0; index < triangles.length; index++) {
    let from = triangles[index][2];
    for (const to of triangles[index]) {
      // Closed-source validation ensures every undirected edge has exactly two sides.
      const key = Math.min(from, to) * positions.length + Math.max(from, to);
      const other = edges.get(key);
      if (other === undefined) edges.set(key, index);
      else if (!blocked[index] && !blocked[other] && dot(frames[index].normal, frames[other].normal) >= minDot) {
        neighbors[index].push(other);
        neighbors[other].push(index);
      }
      from = to;
    }
  }
  const included = new Uint8Array(triangles.length);
  const queue = [];
  for (const pick of picks) {
    const seed = seedTriangle(pick, mesh, frames, ownership, pickRays, tolerance);
    if (blocked[seed]) throw new Error('A fill point is on an excluded face. Pick another point or remove the exclusion.');
    if (included[seed]) continue;
    included[seed] = 1;
    queue.push(seed);
  }
  for (let next = 0; next < queue.length; next++) {
    for (const neighbor of neighbors[queue[next]]) {
      if (included[neighbor]) continue;
      included[neighbor] = 1;
      queue.push(neighbor);
    }
  }
  return included;
}

export function buildFaceMask(mesh, { coverage, picks, excludedPicks, angle }, pickRays) {
  const tolerance = pickTolerance(mesh.positions);
  const exactPicks = coverage === 'selected-surfaces' ? picks : [];
  const pickedFaces = new Set(exactPicks.map(pick => pick.index));
  const excluded = new Set(excludedPicks.map(pick => pick.index));
  const requestedFaces = new Set([...pickedFaces, ...excluded]);
  const ownership = requestedFaces.size ? assignCadFaces(mesh, requestedFaces, pickRays) : null;
  for (const pick of [...exactPicks, ...excludedPicks]) {
    if (!Object.hasOwn(pick, 'point')) continue;
    try {
      seedTriangle(pick, mesh, null, ownership, pickRays, tolerance);
    } catch (error) {
      if (!(error instanceof PickError)) throw error;
      throw new Error(`The pick point does not match the selected CAD face (index ${pick.index}). Pick the face again.`, { cause: error });
    }
  }
  const blocked = new Uint8Array(mesh.triangles.length);
  if (excluded.size) {
    for (let index = 0; index < blocked.length; index++) blocked[index] = excluded.has(ownership[index]);
  }
  const filled = coverage === 'connected-fill' ? floodConnected(mesh, picks, angle, blocked, ownership, pickRays, tolerance) : null;
  const weights = new Float32Array(mesh.triangles.length * 3);
  let active = 0;
  for (let index = 0; index < blocked.length; index++) {
    const selected = filled ? filled[index] : !pickedFaces.size || pickedFaces.has(ownership[index]);
    if (selected && !blocked[index]) active++;
    else weights.fill(1, index * 3, index * 3 + 3);
  }
  if (coverage !== 'whole-body' && !active) throw new Error('Pick at least one surface that is not excluded.');
  return weights;
}
