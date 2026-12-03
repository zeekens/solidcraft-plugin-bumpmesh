// SPDX-License-Identifier: AGPL-3.0-only

export const sourceTolerance = 0.05;
const hitTolerance = 1.1 * sourceTolerance;
const rayOffset = 1.3 * sourceTolerance;
const triangleBatch = 128;

export function excludedFaceIds(picks, bodyName) {
  if (!Array.isArray(picks) || picks.length > 128) throw new Error('Pick up to 128 faces to keep smooth.');
  const faces = new Set();
  for (const pick of picks) {
    if (pick?.type !== 'face' || pick.body !== bodyName || !Number.isSafeInteger(pick.index) || pick.index < 0) {
      throw new Error('Pick excluded faces on the body selected for texturing.');
    }
    faces.add(pick.index);
  }
  return faces;
}

function triangleFrame(positions, [a, b, c]) {
  const p = positions[a], q = positions[b], r = positions[c];
  const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2];
  const vx = r[0] - p[0], vy = r[1] - p[1], vz = r[2] - p[2];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const length = Math.hypot(nx, ny, nz);
  if (!length) throw new Error('A degenerate source triangle prevents reliable face exclusion.');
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

export function buildFaceMask(mesh, faces, pickRays) {
  const { positions, triangles, body } = mesh;
  const weights = new Float32Array(triangles.length * 3);
  const outstanding = new Set(faces);
  for (let start = 0; start < triangles.length; start += triangleBatch) {
    const frames = triangles.slice(start, start + triangleBatch).map(triangle => triangleFrame(positions, triangle));
    const rays = [];
    for (const { center, normal } of frames) {
      // Cast from both sides of the chord. A valid hit must be close to the chord
      // and face the same way, so an opposite wall cannot claim the triangle.
      for (const sign of [1, -1]) {
        rays.push({ origin: center.map((coord, axis) => coord + sign * rayOffset * normal[axis]), dir: normal.map(n => -sign * n) });
      }
    }
    const { hits } = pickRays(rays);
    for (let i = 0; i < frames.length; i++) {
      const face = matchingFace(frames[i], hits[2 * i], hits[2 * i + 1], body);
      if (face === undefined) throw new Error('SolidCraft could not match the mesh to its CAD faces reliably. Clear the face exclusions to texture the whole body.');
      if (faces.has(face)) {
        outstanding.delete(face);
        const corner = 3 * (start + i);
        weights[corner] = weights[corner + 1] = weights[corner + 2] = 1;
      }
    }
  }
  if (outstanding.size) throw new Error('An excluded face is missing from this body. Pick the face again.');
  return weights;
}
