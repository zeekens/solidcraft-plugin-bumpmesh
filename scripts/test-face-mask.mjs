// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { addCapFaceWeights, buildFaceMask, validateFacePicks } from '../engine/face-mask.mjs';

const body = 'Wall';
const plane = [[0, 0, 0], [1, 0, 0], [0, 1, 0]];
const hit = (face, point) => ({ body, face, point, normal: [0, 0, 1] });
const pick = (index, point) => ({ type: 'face', body, index, point });

// STEP repair can shift a wall from 4 to 3 while leaving 4 valid on a
// different face. Check both the command input and the actual mask.
{
  const mesh = { body, positions: [...plane, ...plane.map(([x, y, z]) => [x + 2, y, z])],
    triangles: [[0, 1, 2], [3, 4, 5]] };
  const query = {
    maxRays: 256,
    pick(rays) {
      return { hits: rays.map(({ origin: [x, y] }) => [hit(x < 2 ? 3 : 4, [x, y, 0])]) };
    },
  };
  const original = [0.2, 0.2, 0];
  const fresh = pick(3, original);
  const indexOnly = { type: 'face', body, index: 4 };
  const mask = (picks, excludedPicks = []) => buildFaceMask(mesh, {
    coverage: picks.length ? 'selected-surfaces' : 'whole-body', picks, excludedPicks,
  }, query);
  for (const point of [undefined, null, [], [0, 0], [1, 2, 3, 4], ['0', 0, 0], [0, NaN, 0], [0, 0, Infinity], Array(3)]) {
    assert.throws(() => validateFacePicks([fresh, pick(4, point)], body, 'faces'), /original pick point/);
  }
  for (const invalid of [indexOnly, pick(4, original)]) {
    const reason = invalid === indexOnly ? /original pick point/ : /does not match/;
    assert.throws(() => mask([invalid]), reason);
    assert.throws(() => mask([], [invalid]), reason);
    assert.throws(() => mask([fresh], [invalid]), reason);
  }
  assert.deepEqual([...mask([fresh])], [0, 0, 0, 1, 1, 1]);
  assert.deepEqual([...mask([], [fresh])], [1, 1, 1, 0, 0, 0]);
}

// Only hits along the face normal establish ownership. A competing face
// reached along either tangent must veto a stale or ambiguous pick.
{
  const mesh = { body, positions: plane, triangles: [[0, 1, 2]] };
  const mask = (point, other, normalHit = true) => buildFaceMask(mesh, {
    coverage: 'selected-surfaces', picks: [pick(4, point)], excludedPicks: [],
  }, {
    maxRays: 12,
    pick(rays) {
      if (rays.length === 2) return { hits: [[hit(4, [1/3, 1/3, 0])], []] };
      return { hits: rays.map(({ dir }) => {
        if (dir[2]) return normalHit ? [hit(4, [point[0], point[1], 0])] : [];
        return dir[other] ? [hit(3, point)] : [hit(4, point)];
      }) };
    },
  });
  assert.throws(() => mask([0, 0.3, 0.04], 0), /does not match/);
  assert.throws(() => mask([0.3, 0, 0.04], 1), /does not match/);
  assert.throws(() => mask([0.3, 0, 0], 1), /does not match/);
  assert.throws(() => mask([0.2, 0.3, 0], -1, false), /does not match/);
}

// On a large thin shell the longer normal probe reaches the opposite
// wall. It is outside the 0.25 mm pick tolerance, unlike an equally
// distant oblique hit whose local plane passes close to the click.
{
  const mesh = { body, positions: [[0, 0, 0], [200, 0, 0], [0, 200, 0]], triangles: [[0, 1, 2]] };
  const point = [10, 10, 0.01];
  const options = { coverage: 'selected-surfaces', picks: [pick(3, point)], excludedPicks: [] };
  const mask = (normal, wall = 0.4) => buildFaceMask(mesh, options, {
    maxRays: 12,
    pick(rays) {
      if (rays.length === 2) return { hits: [[hit(3, [200/3, 200/3, 0])], []] };
      return { hits: rays.map(({ origin, dir }) => !dir[2] ? [] : origin[2] > wall
        ? [{ ...hit(4, [10, 10, wall]), normal }] : [hit(3, [10, 10, 0])]) };
    },
  });
  assert.deepEqual([...mask([0, 0, -1])], [0, 0, 0]);
  assert.throws(() => mask([0.8, 0, -0.6]), /does not match/);
  // A ray starting on the competing face may not report a hit at t=0.
  const diagonal = Array(3).fill(1 / Math.sqrt(3));
  assert.throws(() => mask(diagonal, point[2] + Math.sqrt(3) * 0.25), /does not match/);
}

// On each side of a narrow channel a fin hides the true wall from
// the far probe. The host only reports the first hit on a given body.
{
  const mesh = { body, positions: plane, triangles: [[0, 1, 2]] };
  const point = [0.002, 0.3, 0.025];
  const options = { coverage: 'selected-surfaces', picks: [pick(4, point)], excludedPicks: [] };
  const query = {
    maxRays: 12,
    pick(rays) {
      if (rays.length === 2) return { hits: [[hit(4, [1/3, 1/3, 0])], []] };
      return { hits: rays.map(({ origin, dir }) => {
        if (dir[2]) return [hit(4, [point[0], point[1], 0])];
        if (!dir[0]) return [];
        const x = origin[0] < -0.07 ? -0.07 : origin[0] > 0.09 ? 0.09 : 0;
        return [{ ...hit(x ? 5 : 3, [x, point[1], point[2]]), normal: [1, 0, 0] }];
      }) };
    },
  };
  assert.throws(() => buildFaceMask(mesh, options, query), /does not match/);
}

// The host adapter can split a point probe across two calls in a tight
// reply budget. Keep the six pairs for each point together here.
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
  assert.deepEqual(sizes, [6, 6, 4, 12, 12, 12]);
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
      const match = rays.length === 12 ? hit(8, point)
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
  const face = pick(0, [0.1, 0.1, 0]);
  const selected = { coverage: 'selected-surfaces', picks: [face], excludedPicks: [] };
  const run = (corners, options = selected, center = [[], []]) => {
    let queries = 0;
    return buildFaceMask(mesh, options, {
      maxRays: 12,
      pick(rays) {
        if (!queries++) return { hits: center };
        assert.equal(rays.length, 12);
        if (queries === 3) return { hits: rays.map(() => [hit(0, face.point)]) };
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
