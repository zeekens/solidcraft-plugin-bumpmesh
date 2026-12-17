// SPDX-License-Identifier: AGPL-3.0-only

// Conforming subdivision for selected surfaces. The browser pipeline refines
// first and decimates afterwards. In the sandbox even its intermediate mesh
// must fit. Split the longest edge in the mask first, on both sides at
// once. This keeps narrow strips sampled and avoids leaving T-junctions.
export function refineMask(mesh, weights, spacing, maxVertices, maxTriangles) {
  const { positions, triangles } = mesh;
  const excluded = new Uint8Array(maxTriangles);
  const links = new Map();
  const heap = [];
  // Two triangles per square of the requested spacing. Compare squared
  // cross products and edge lengths to avoid square roots.
  const goal = spacing ** 4;
  const maxEdge2 = 2 * spacing * spacing;
  const key = (a, b) => a * maxVertices + b;
  const length2 = (a, b) => {
    const i = a * 3, j = b * 3;
    const x = positions[i] - positions[j];
    const y = positions[i + 1] - positions[j + 1];
    const z = positions[i + 2] - positions[j + 2];
    return x * x + y * y + z * z;
  };

  function queue(face, a, b, c, areaSquared) {
    // Area alone overlooks narrow triangles. Check the cell diagonal too,
    // and split by length so neighbours stay at comparable scales.
    const ab = length2(a, b), bc = length2(b, c), ca = length2(c, a);
    const longest = Math.max(ab, bc, ca);
    if (areaSquared <= goal && longest <= maxEdge2) return;
    const edge = bc > ab && bc >= ca ? 1 : ca > ab ? 2 : 0;
    let i = heap.length;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (heap[parent].longest >= longest) break;
      heap[i] = heap[parent];
      i = parent;
    }
    heap[i] = { face, a, b, c, edge, longest };
  }

  function take() {
    const entry = heap[0], tail = heap.pop();
    if (heap.length) {
      let i = 0;
      while (i * 2 + 1 < heap.length) {
        let child = i * 2 + 1;
        if (child + 1 < heap.length && heap[child + 1].longest > heap[child].longest) child++;
        if (heap[child].longest <= tail.longest) break;
        heap[i] = heap[child];
        i = child;
      }
      heap[i] = tail;
    }
    return entry;
  }

  function assign(face, a, b, c, masked) {
    triangles[3 * face] = a;
    triangles[3 * face + 1] = b;
    triangles[3 * face + 2] = c;
    excluded[face] = masked;
    links.set(key(a, b), face);
    links.set(key(b, c), face);
    links.set(key(c, a), face);
    if (masked) return;
    const i = 3 * a, j = 3 * b, k = 3 * c;
    const ux = positions[j] - positions[i], uy = positions[j + 1] - positions[i + 1], uz = positions[j + 2] - positions[i + 2];
    const vx = positions[k] - positions[i], vy = positions[k + 1] - positions[i + 1], vz = positions[k + 2] - positions[i + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    queue(face, a, b, c, x * x + y * y + z * z);
  }

  for (let i = 0; i < triangles.length; i += 3) {
    assign(i / 3, triangles[i], triangles[i + 1], triangles[i + 2], weights[i]);
  }
  let limited = false;
  while (heap.length) {
    let { face, a, b, c, edge } = take();
    // Splitting the opposite side of this edge may already have replaced it.
    const start = 3 * face;
    if (triangles[start] !== a || triangles[start + 1] !== b || triangles[start + 2] !== c) continue;
    const m = positions.length / 3;
    if (m >= maxVertices || triangles.length / 3 + 2 > maxTriangles) {
      limited = true;
      break;
    }
    if (edge === 1) [a, b, c] = [b, c, a];
    else if (edge === 2) [a, b, c] = [c, a, b];
    const other = links.get(key(b, a));
    if (other === undefined) throw new Error('Cannot refine an open edge.');
    const offset = 3 * other;
    const d = triangles[offset] + triangles[offset + 1] + triangles[offset + 2] - a - b;
    for (let i = 0; i < 3; i++) positions.push((positions[3 * a + i] + positions[3 * b + i]) * 0.5);
    links.delete(key(a, b));
    links.delete(key(b, a));
    assign(face, a, m, c, 0);
    assign(triangles.length / 3, m, b, c, 0);
    assign(other, b, m, d, excluded[other]);
    assign(triangles.length / 3, m, a, d, excluded[other]);
  }
  const output = new Float32Array(triangles.length * 3);
  const faceWeights = new Float32Array(triangles.length);
  for (let i = 0; i < triangles.length; i++) {
    const j = 3 * triangles[i];
    output[3 * i] = positions[j];
    output[3 * i + 1] = positions[j + 1];
    output[3 * i + 2] = positions[j + 2];
    faceWeights[i] = excluded[Math.floor(i / 3)];
  }
  return { positions: output, faceWeights, limited };
}
