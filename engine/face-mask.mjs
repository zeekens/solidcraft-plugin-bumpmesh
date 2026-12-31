// SPDX-License-Identifier: AGPL-3.0-only

export const sourceTolerance = 0.05;
const hitTolerance = 1.1 * sourceTolerance;
const rayOffset = 1.3 * sourceTolerance;
const normalRays = 4;
const raysPerPoint = 3 * normalRays;

// Keep complete groups of rays together within the host's reply budget.
// In very crowded scenes the host adapter can still split a single group.
const batchSize = (query, rays) => Math.max(1, Math.floor(query.maxRays / rays));

// A STEP repair can reuse a valid face index for a different wall. Never
// reconstruct a missing point from the current face at that index.
function requirePickPoint({ index, point }) {
  if (!Array.isArray(point) || point.length !== 3 ||
      !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) {
    throw new Error(`Face ${index} needs its original pick point [x, y, z]. Pick the face again or select it anew from model.faces.`);
  }
  return point;
}

export function validateFacePicks(picks, bodyName, label) {
  if (!Array.isArray(picks) || picks.length > 128) throw new Error(`Pick up to 128 faces in ${label}.`);
  for (const pick of picks) {
    if (pick?.type !== 'face' || pick.body !== bodyName || !Number.isSafeInteger(pick.index) || pick.index < 0) {
      throw new Error(`Pick ${label} on the body selected for texturing.`);
    }
    requirePickPoint(pick);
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

function matchingFace({ center, normal }, forward, reverse, body, planar) {
  let face;
  for (const hit of [...forward, ...reverse]) {
    if (hit.body !== body || !Number.isSafeInteger(hit.face) || hit.face < 0) continue;
    const [x, y, z] = hit.point;
    const distance = Math.hypot(x - center[0], y - center[1], z - center[2]);
    const facing = hit.normal[0] * normal[0] + hit.normal[1] * normal[1] + hit.normal[2] * normal[2];
    if (distance > hitTolerance || facing < 0.7) continue;
    // Keep an ambiguous hit distinct from a miss. Never guess between faces.
    if (planar && (distance > 1e-5 || facing < 0.99999)) return null;
    if (face !== undefined && face !== hit.face) return null;
    face = hit.face;
  }
  return face;
}

function faceHits(frames, body, query, planar = false, offset = rayOffset) {
  const rays = [];
  for (const { center, normal } of frames) {
    // Cast from both sides of the chord. A valid hit must be close to the chord
    // and face the same way, so an opposite wall cannot claim the triangle.
    for (const sign of [1, -1]) {
      rays.push({ origin: center.map((coord, axis) => coord + sign * offset * normal[axis]), dir: normal.map(n => -sign * n) });
    }
  }
  const { hits } = query.pick(rays);
  return frames.map((frame, index) => matchingFace(frame, hits[2 * index], hits[2 * index + 1], body, planar));
}

const unmatched = 'SolidCraft could not match the mesh to its CAD faces reliably. Use Connected fill or clear the CAD face picks.';

// A chord along a tight curve can put a thin triangle's centroid under
// raised lettering. Probe inside each corner, without widening the tolerance
// or using the picked face as a hint. Only accept corroborated planar hits.
function recoverPlanarFaces(mesh, missing, query, assigned, outstanding) {
  const fractions = [0.9, 0.95];
  const probesPerTriangle = 3 * fractions.length;
  const perBatch = batchSize(query, 2 * probesPerTriangle);
  for (let start = 0; start < missing.length; start += perBatch) {
    const batch = missing.slice(start, start + perBatch);
    const probes = [];
    for (const index of batch) {
      const triangle = mesh.triangles[index];
      const { center, normal } = triangleFrame(mesh.positions, triangle);
      for (const id of triangle) {
        const vertex = mesh.positions[id];
        for (const fraction of fractions) {
          probes.push({ normal, center: center.map((v, axis) => v + fraction * (vertex[axis] - v)) });
        }
      }
    }
    const hits = faceHits(probes, mesh.body, query, true);
    for (let i = 0; i < batch.length; i++) {
      const matches = hits.slice(i * probesPerTriangle, (i + 1) * probesPerTriangle).filter(face => face !== undefined);
      const face = matches[0];
      if (matches.length < 2 || face === null || matches.some(other => other !== face)) throw new Error(unmatched);
      assigned[batch[i]] = face;
      outstanding.delete(face);
    }
  }
}

// A reconstructed shallow wall can miss both rays from the standard offset.
// Pack only misses into closer probe batches. Conflicts stay unresolved.
function retryMisses(indices, frameAt, body, query, assigned) {
  if (!indices.length) return;
  const hits = faceHits(indices.map(frameAt), body, query, false, sourceTolerance / 10);
  for (let i = 0; i < indices.length; i++) assigned[indices[i]] = hits[i];
}

function seedHits(frames, body, query, targetFace) {
  const hits = faceHits(frames, body, query);
  const missed = [];
  for (let i = 0; i < hits.length; i++) {
    // Neighbor candidates are in distance order. Only earlier misses can
    // displace a confirmed match. A batch of independent seeds needs all hits.
    if (hits[i] === targetFace && targetFace !== undefined) break;
    if (hits[i] === undefined) missed.push(i);
  }
  // Keep the seed batch intact so odd ray capacities use both replies fully.
  retryMisses(missed, i => frames[i], body, query, hits);
  return hits;
}

function assignCadFaces(mesh, requested, query, fillFrames) {
  const { positions, triangles, body } = mesh;
  const triangleBatch = batchSize(query, 2);
  const assigned = new Array(triangles.length);
  const outstanding = new Set(requested);
  const missing = [];
  const frameAt = i => fillFrames ? fillFrames[i] : triangleFrame(positions, triangles[i]);
  for (let start = 0; start < triangles.length; start += triangleBatch) {
    const frames = [];
    for (let i = start; i < Math.min(start + triangleBatch, triangles.length); i++) frames.push(frameAt(i));
    const hits = faceHits(frames, body, query);
    for (let i = 0; i < frames.length; i++) {
      const face = hits[i];
      if (face === null) throw new Error(unmatched);
      if (face === undefined) missing.push(start + i);
      else {
        assigned[start + i] = face;
        outstanding.delete(face);
      }
    }
  }
  const planar = [];
  for (let start = 0; start < missing.length; start += triangleBatch) {
    const batch = missing.slice(start, start + triangleBatch);
    retryMisses(batch, frameAt, body, query, assigned);
    for (const index of batch) {
      const face = assigned[index];
      if (face === null) throw new Error(unmatched);
      if (face === undefined) planar.push(index);
      else outstanding.delete(face);
    }
  }
  if (planar.length) recoverPlanarFaces(mesh, planar, query, assigned, outstanding);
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

// A plane's unit normal has a component of at least 1/sqrt(3) along
// one of the three probe axes. Account for that oblique ray distance.
const pointEpsilon = 1e-7;
const probeReach = tolerance => Math.sqrt(3) * (tolerance + pointEpsilon);

function appendPointRays(rays, point, normal, tolerance) {
  // A stale index can point to an adjacent wall. Its normal may run
  // parallel to the actual face, hiding that closer hit near an edge.
  const side = cross(normal, Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0]);
  const length = Math.hypot(...side);
  const tangent = side.map(n => n / length);
  // Only the first hit per body is visible. Start both near the pick
  // (inside narrow channels) and just beyond the search interval
  // (a face at the ray origin can be missed).
  const margin = 1e-4;
  const offsets = [margin, probeReach(tolerance) + margin];
  for (const axis of [normal, tangent, cross(normal, tangent)]) {
    for (const offset of offsets) {
      for (const sign of [-1, 1]) {
        rays.push({ origin: point.map((v, i) => v + sign * offset * axis[i]), dir: axis.map(n => -sign * n) });
      }
    }
  }
}

function exactPointMatches({ point, index }, body, hits, start, tolerance) {
  const reach = probeReach(tolerance);
  let other = Infinity, expected = Infinity;
  let ambiguous = false;
  for (let i = start; i < start + raysPerPoint; i++) {
    for (const hit of hits[i]) {
      if (hit.body !== body || !Number.isSafeInteger(hit.face)) continue;
      const distance = Math.hypot(hit.point[0] - point[0], hit.point[1] - point[1], hit.point[2] - point[2]);
      // Tangential probes can veto a pick, never establish one.
      if (hit.face !== index) {
        other = Math.min(other, distance);
        // The extra ray length compensates for incidence angle. Compare
        // local perpendicular distance against the original pick tolerance.
        if (distance <= reach && Math.abs(dot(sub(hit.point, point), hit.normal)) <= tolerance + pointEpsilon) {
          ambiguous = true;
        }
      } else if (i < start + normalRays) expected = Math.min(expected, distance);
    }
  }
  if (expected > tolerance || expected + pointEpsilon >= other) return false;
  // An exact hit can distinguish even the two sides of a thin wall.
  // For a display chord, a nearby oblique hit could be the actual face.
  // Ask for another pick instead of ranking two plausible surfaces.
  return expected <= pointEpsilon || !ambiguous;
}

function pickError(pick, message, exact) {
  return new Error(exact
    ? `The pick point does not match the selected CAD face (index ${pick.index}). Pick the face again.`
    : message);
}

const mismatch = 'The fill point does not match the selected face. Pick the surface again.';

function nearestTriangle(point, { positions, triangles }, frames, indices, tolerance, alternatives) {
  const limit = tolerance ** 2;
  let nearest;
  const count = indices ? indices.length : triangles.length;
  scan: for (let i = 0; i < count; i++) {
    const index = indices ? indices[i] : i;
    const triangle = triangles[index];
    const a = positions[triangle[0]], b = positions[triangle[1]], c = positions[triangle[2]];
    for (let axis = 0; axis < 3; axis++) {
      if (point[axis] < Math.min(a[axis], b[axis], c[axis]) - tolerance ||
          point[axis] > Math.max(a[axis], b[axis], c[axis]) + tolerance) continue scan;
    }
    const normal = frames?.[index].normal ?? triangleFrame(positions, triangle).normal;
    const distance = distanceSquared(point, [a, b, c], normal);
    if (distance <= limit) {
      if (alternatives) alternatives.push({ index, distance, normal });
      if (!nearest || distance < nearest.distance) nearest = { index, distance, normal };
    }
  }
  return nearest;
}

function locatePick(pick, mesh, frames, indices, tolerance) {
  const point = requirePickPoint(pick);
  const nearest = nearestTriangle(point, mesh, frames, indices, tolerance);
  if (nearest) return nearest;
  // With exclusions, fill searches only the requested CAD face. On a miss,
  // distinguish a stale face reference from a point outside the entire body.
  if (frames && indices && nearestTriangle(point, mesh, frames, null, tolerance)) {
    throw new Error(mismatch);
  }
  throw pickError(pick, 'The fill point no longer lies on the selected body. Pick the surface again.', !frames);
}

function findMatchingNeighbor(pick, mesh, frames, query, tolerance) {
  // CAD chords can lie behind a nearer neighboring triangle on a thin part.
  // Only collect the full candidate list for one ambiguous seed at a time.
  const candidates = [];
  nearestTriangle(pick.point, mesh, frames, null, tolerance, candidates);
  candidates.sort((a, b) => a.distance - b.distance);
  const triangleBatch = batchSize(query, 2);
  for (let start = 1; start < candidates.length; start += triangleBatch) {
    const batch = candidates.slice(start, start + triangleBatch);
    const faces = seedHits(batch.map(({ index }) => frames[index]), mesh.body, query, pick.index);
    const found = faces.indexOf(pick.index);
    if (found >= 0) return batch[found];
  }
  throw new Error(mismatch);
}

function validatePoints(picks, mesh, frames, ownership, query, tolerance) {
  if (!picks.length) return [];
  const byFace = new Map();
  if (ownership) {
    for (const pick of picks) byFace.set(pick.index, []);
    for (let i = 0; i < ownership.length; i++) byFace.get(ownership[i])?.push(i);
  }
  // Both the two ownership rays and the 12 point rays must fill whole
  // replies until the last batch. With an odd capacity, use two replies
  // for ownership instead of rounding down. The adapter splits the rays
  // in order, even mid-pick, so every hit stays with its original point.
  const seeds = [];
  const pointBatch = query.maxRays % 2 ? query.maxRays : batchSize(query, 2);
  for (let start = 0; start < picks.length; start += pointBatch) {
    const batch = picks.slice(start, start + pointBatch);
    const nearest = batch.map(pick => locatePick(pick, mesh, frames, byFace.get(pick.index), tolerance));
    // Connected fill without exclusions has no full CAD ownership map.
    const faces = ownership ? null : seedHits(nearest.map(({ index }) => frames[index]), mesh.body, query);
    const rays = [];
    for (let i = 0; i < batch.length; i++) {
      const pick = batch[i];
      const { index, normal } = faces && faces[i] !== pick.index
        ? findMatchingNeighbor(pick, mesh, frames, query, tolerance) : nearest[i];
      seeds.push(index);
      appendPointRays(rays, pick.point, normal, tolerance);
    }
    const { hits } = query.pick(rays);
    for (let i = 0; i < batch.length; i++) {
      if (!exactPointMatches(batch[i], mesh.body, hits, i * raysPerPoint, tolerance)) {
        throw pickError(batch[i], mismatch, !frames);
      }
    }
  }
  return seeds;
}

function floodConnected(mesh, frames, seeds, angle, blocked) {
  const { positions, triangles } = mesh;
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
  for (const seed of seeds) {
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

// Match BumpMesh's buildCombinedFaceWeights on the same Float32 triangle
// positions the export pipeline receives. Keep any earlier CAD exclusions.
export function addCapFaceWeights(positions, faceWeights, { bottomAngleLimit, topAngleLimit }) {
  if (bottomAngleLimit <= 0 && topAngleLimit <= 0) return faceWeights;
  const weights = faceWeights ?? new Float32Array(positions.length / 3);
  for (let i = 0; i < positions.length; i += 9) {
    const corner = i / 3;
    if (weights[corner] > 0.99) continue;
    const ax = positions[i], ay = positions[i + 1], az = positions[i + 2];
    const ux = positions[i + 3] - ax, uy = positions[i + 4] - ay, uz = positions[i + 5] - az;
    const vx = positions[i + 6] - ax, vy = positions[i + 7] - ay, vz = positions[i + 8] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const area = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const normalZ = area > 1e-12 ? nz / area : 0;
    const limit = normalZ < 0 ? bottomAngleLimit : topAngleLimit;
    const angle = Math.acos(Math.abs(normalZ)) * (180 / Math.PI);
    if (limit > 0 && angle <= limit) weights.fill(1, corner, corner + 3);
  }
  return weights;
}

export function buildFaceMask(mesh, { coverage, picks, excludedPicks, angle, depth }, query) {
  const tolerance = pickTolerance(mesh.positions);
  const exactPicks = coverage === 'selected-surfaces' ? picks : [];
  const pickedFaces = new Set(exactPicks.map(pick => pick.index));
  const excluded = new Set(excludedPicks.map(pick => pick.index));
  const requestedFaces = new Set([...pickedFaces, ...excluded]);
  const frames = coverage === 'connected-fill' ? mesh.triangles.map(triangle => triangleFrame(mesh.positions, triangle)) : null;
  const ownership = requestedFaces.size ? assignCadFaces(mesh, requestedFaces, query, frames) : null;
  validatePoints([...exactPicks, ...excludedPicks], mesh, null, ownership, query, tolerance);
  const blocked = new Uint8Array(mesh.triangles.length);
  if (excluded.size) {
    for (let index = 0; index < blocked.length; index++) blocked[index] = excluded.has(ownership[index]);
  }
  const seeds = frames && validatePoints(picks, mesh, frames, ownership, query, tolerance);
  const filled = seeds && floodConnected(mesh, frames, seeds, angle, blocked);
  const weights = new Float32Array(mesh.triangles.length * 3);
  let active = 0;
  for (let index = 0; index < blocked.length; index++) {
    const selected = filled ? filled[index] : !pickedFaces.size || pickedFaces.has(ownership[index]);
    if (selected && !blocked[index]) active++;
    else weights.fill(1, index * 3, index * 3 + 3);
  }
  if (!active) {
    if (coverage !== 'whole-body') throw new Error('Pick at least one surface that is not excluded.');
    if (depth !== 0) throw new Error('All surfaces are excluded. Remove at least one face from the exclusions.');
  }
  return weights;
}
