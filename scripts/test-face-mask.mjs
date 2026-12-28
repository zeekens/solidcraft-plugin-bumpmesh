// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { addCapFaceWeights, buildFaceMask } from '../engine/face-mask.mjs';

const body = 'Wall';
const plane = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
const hit = (face, point) => ({ body, face, point, normal: [0, 0, 1] });
const pick = (index, point) => ({ type: 'face', body, index, point });

// A reply budget of seven rays fits three complete triangle probes or
// one complete point probe. Never send a large batch with a tiny remainder.
{
  const mesh = { body, positions: [], triangles: [] };
  for (let i = 0; i < 8; i++) {
    mesh.positions.push(...plane.map(([x, y, z]) => [x + 2 * i, y, z]));
    mesh.triangles.push([3 * i, 3 * i + 1, 3 * i + 2]);
  }
  const sizes = [];
  const query = {
    maxRays: 7,
    pick(rays) {
      sizes.push(rays.length);
      return { hits: rays.map(({ origin: [x, y] }) => [hit(Math.floor(x / 2), [x, y, 0])]) };
    },
  };
  const mask = buildFaceMask(mesh, {
    coverage: 'selected-surfaces', picks: [pick(5, [10.1, 0.1, 0]), pick(1, [2.4, 0.1, 0])],
    excludedPicks: [pick(1, [2.1, 0.1, 0])],
  }, query);
  assert.deepEqual(sizes, [6, 6, 4, 4, 4, 4]);
  assert.deepEqual(mask, new Float32Array(24).fill(1).fill(0, 15, 18));
}

// The first display chord is closer to the click, but belongs to the wrong
// face. The second chord must still be tried before the native point check.
{
  const mesh = {
    body, positions: [...plane, ...plane.map(([x, y]) => [x, y, 0.04])],
    triangles: [[0, 1, 2], [3, 4, 5]],
  };
  const point = [0.2, 0.2, 0.01];
  const options = { coverage: 'connected-fill', picks: [pick(8, point)], excludedPicks: [], angle: 12 };
  const query = {
    maxRays: 256,
    pick(rays) {
      const match = rays.length === 4 ? hit(8, point)
        : rays[0].origin[2] < 0.08 ? hit(7, [1/3, 1/3, 0]) : hit(8, [1/3, 1/3, 0.04]);
      return { hits: rays.map(() => [match]) };
    },
  };
  assert.deepEqual([...buildFaceMask(mesh, options, query)], [1, 1, 1, 0, 0, 0]);
  assert.throws(() => buildFaceMask(mesh, { ...options, picks: [pick(9, point)] }, query), /does not match/);
}
// The centroid can fall under raised text. A nearby wall, an inconsistent
// probe or a single lucky hit must not decide ownership, even for exclusions.
{
  const mesh = { body, positions: plane, triangles: [[0, 1, 2]] };
  const face = { type: 'face', body, index: 0 };
  const selected = { coverage: 'selected-surfaces', picks: [face], excludedPicks: [] };
  const run = (corners, options = selected, center = [[], []]) => {
    let queries = 0;
    return buildFaceMask(mesh, options, {
      maxRays: 12,
      pick(rays) {
        if (!queries++) return { hits: center };
        assert.equal(rays.length, 12);
        const hits = rays.map(({ origin: [x, y] }, i) => {
          assert(x > 0 && y > 0 && x + y < 1);
          const sample = corners[Math.floor(i / 2)];
          return sample == null ? [] : [hit(sample.face ?? sample, [x, y, sample.z ?? 0])];
        });
        return { hits };
      },
    });
  };
  const consensus = [null, null, 0, 0];
  assert.deepEqual([...run(consensus)], [0, 0, 0]);
  assert.throws(() => run(consensus, { coverage: 'whole-body', excludedPicks: [face] }), /All surfaces/);
  assert.throws(() => run([0]), /could not match/);
  assert.throws(() => run([0, 0, { face: 0, z: 0.002 }]), /could not match/);
  assert.throws(() => run([0, 0, 1]), /could not match/);
  assert.throws(() => run([1, 1]), /face is missing/);
  assert.throws(() => run([0, 0], selected, [[hit(0, [1/3, 1/3, 0])], [hit(1, [1/3, 1/3, 0])]]), /could not match/);
}

// The pre-subdivision mask protects both caps and preserves CAD exclusions.
{
  const soup = new Float32Array([
    0, 0, 0, 1, 0, 0, 0, 1, 0,   // Top.
    0, 0, 0, 0, 1, 0, 1, 0, 0,   // Bottom.
    0, 0, 0, 1, 0, 0, 0, 0, 1,   // Vertical.
    0, 0, 0, 1, 0, 0, 0, 1, 0.2, // Inside the cap angle.
    0, 0, 0, 1, 0, 0, 0, 1, 0.3, // Outside the cap angle.
  ]);
  assert.equal(addCapFaceWeights(soup, null, { bottomAngleLimit: 0, topAngleLimit: 0 }), null);
  const angles = { bottomAngleLimit: 15, topAngleLimit: 15 };
  assert.deepEqual([...addCapFaceWeights(soup, null, angles)],
    [1, 1, 1, 1, 1, 1, 0, 0, 0, 1, 1, 1, 0, 0, 0]);
  const excludedWall = new Float32Array(15).fill(1, 6, 9);
  assert.deepEqual([...addCapFaceWeights(soup, excludedWall, { ...angles, topAngleLimit: 0 })],
    [0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0]);
}
console.log('Verified bounded CAD batches, exclusion precedence, thin-wall seed fallback and cap masks.');
