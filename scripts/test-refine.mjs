// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { refineMask } from '../engine/refine.mjs';

// The top is active. The vertical walls share its edges but stay pinned.
function box(width, length) {
  return {
    positions: [0,0,0, width,0,0, width,length,0, 0,length,0, 0,0,1, width,0,1, width,length,1, 0,length,1],
    triangles: [4,5,6, 4,6,7, 0,2,1, 0,3,2, 0,1,5, 0,5,4, 1,2,6, 1,6,5, 2,3,7, 2,7,6, 3,0,4, 3,4,7],
  };
}

function check(width, length, maxVertices, maxTriangles, limited) {
  const mesh = box(width, length);
  const weights = new Float32Array(mesh.triangles.length).fill(1, 6);
  const result = refineMask(mesh, weights, 1, maxVertices, maxTriangles);
  assert.equal(result.limited, limited);
  assert(mesh.positions.length / 3 <= maxVertices);
  assert(mesh.triangles.length / 3 <= maxTriangles);
  assert.equal(result.positions.length, mesh.triangles.length * 3);
  assert.equal(result.faceWeights.length, mesh.triangles.length);

  const edges = new Set();
  for (let i = 0; i < mesh.triangles.length; i += 3) {
    const ids = mesh.triangles.slice(i, i + 3);
    const top = ids.every(id => mesh.positions[3 * id + 2] === 1);
    for (let j = 0; j < 3; j++) {
      const a = ids[j], b = ids[(j + 1) % 3];
      assert.notEqual(a, b);
      assert(!edges.has(a + '/' + b));
      edges.add(a + '/' + b);
      assert.equal(result.faceWeights[i + j], top ? 0 : 1);
      const p = mesh.positions.slice(3 * a, 3 * a + 3);
      const start = 3 * (i + j);
      assert.deepEqual([...result.positions.slice(start, start + 3)], p.map(Math.fround));
      if (top && !limited) {
        const d = Math.hypot(p[0] - mesh.positions[3 * b], p[1] - mesh.positions[3 * b + 1]);
        assert(d <= Math.SQRT2 + 1e-8, 'A long narrow triangle escaped refinement');
      }
    }
  }
  for (const pair of edges) assert(edges.has(pair.split('/').reverse().join('/')), 'Unpaired edge');
  return result;
}

check(0.04, 20, 2000, 4000, false);
check(3, 5, 2000, 4000, false);
check(10, 10, 100, 19, true);
assert.deepEqual(check(20, 20, 55, 1024, true), check(20, 20, 55, 1024, true));

// With one vertex left, prefer a long thin patch over a shorter but larger
// one. The second component is translated to avoid any shared coordinates.
const strip = box(0.04, 20), square = box(6, 6);
const pair = {
  positions: [...strip.positions, ...square.positions.map((v, i) => i % 3 ? v : v + 10)],
  triangles: [...strip.triangles, ...square.triangles.map(id => id + 8)],
};
const mask = new Float32Array(pair.triangles.length).fill(1).fill(0, 0, 6).fill(0, 36, 42);
assert(refineMask(pair, mask, 1, 17, 100).limited);
assert.deepEqual(pair.positions.slice(-3), [0.02, 10, 1]);
console.log('Verified shared edges, narrow patches, mask inheritance and both mesh limits.');
