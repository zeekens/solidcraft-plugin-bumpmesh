import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';

const [cli, plugins, design, expectedVersion, archive] = process.argv.slice(2);
const name = 'solidcraft-bumpmesh.apply-bumpmesh';
const pluginArgs = ['--plugins-dir', plugins, '--keep-plugin-approvals'];

function install(params) {
  const run = spawnSync(cli, [...pluginArgs, 'run', '-', '--quiet', '--results'], {
    encoding: 'utf8', windowsHide: true, timeout: 15_000,
    input: JSON.stringify([{ command: 'plugin.install', params }]),
  });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr || run.stdout);
  return JSON.parse(run.stdout)[0];
}

const reviewed = install({ path: archive, dry_run: true });
assert.equal(reviewed.version, expectedVersion);
const installed = install({ path: archive, approval: reviewed.approval, archive: reviewed.archive });
assert(installed.installed, 'The test plugin was not installed for the MCP check.');

const child = spawn(cli, [...pluginArgs, 'mcp', '--headless',
  '--in', design, '--structured'], { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
const output = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
const deadline = setTimeout(() => child.kill(), 90_000);
let sequence = 0;

function send(message) {
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

async function request(method, params = {}) {
  const id = ++sequence;
  send({ id, method, params });
  for (;;) {
    const line = await output.next();
    assert(!line.done, `SolidCraft MCP stopped while handling ${method}.`);
    const response = JSON.parse(line.value);
    if (response.id === id) {
      assert(!response.error, JSON.stringify(response.error));
      return response.result;
    }
  }
}

function call(tool, args) {
  return request('tools/call', { name: tool, arguments: args });
}

function resultOf(reply) {
  assert(!reply.isError, JSON.stringify(reply.content));
  return reply.structuredContent.result;
}

async function bodies() {
  const reply = await call('execute', { command: 'document.inspect', params: {
    bodies: 'names', timeline: false, sketches: false, measure: false,
  } });
  return resultOf(reply).bodies;
}

const execute = async (command, params = {}) => resultOf(await call('execute', { command, params }));

function narrowSlot() {
  const x = [0, 5, 5.25, 10.25], y = [0, 4, 10], z = [0, 5];
  const occupied = (i, j, k) => i >= 0 && i < 3 && j >= 0 && j < 2 && k === 0 && (i !== 1 || j !== 1);
  const sides = [
    [[-1, 0, 0], [0, 4, 7, 3]], [[1, 0, 0], [1, 2, 6, 5]],
    [[0, -1, 0], [0, 1, 5, 4]], [[0, 1, 0], [3, 7, 6, 2]],
    [[0, 0, -1], [0, 3, 2, 1]], [[0, 0, 1], [4, 5, 6, 7]],
  ];
  const ids = new Map(), positions = [], triangles = [];
  const vertexId = point => {
    const key = point.join(',');
    if (!ids.has(key)) {
      ids.set(key, positions.length / 3);
      positions.push(...point);
    }
    return ids.get(key);
  };
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) {
    if (!occupied(i, j, 0)) continue;
    const corners = [[0,0,0], [1,0,0], [1,1,0], [0,1,0], [0,0,1], [1,0,1], [1,1,1], [0,1,1]];
    for (const [[dx, dy, dz], face] of sides) {
      if (occupied(i + dx, j + dy, dz)) continue;
      const [a, b, c, d] = face.map(index => {
        const [u, v, w] = corners[index];
        return vertexId([x[i + u], y[j + v], z[w]]);
      });
      triangles.push(a, b, c, a, c, d);
    }
  }
  assert.equal(triangles.length / 3, 44);
  return { name: 'Narrow slot', positions, triangles };
}

try {
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'bumpmesh-windows-test', version: '1' } });
  send({ method: 'notifications/initialized' });
  const { tools } = await request('tools/list');
  const tool = tools.find(candidate => candidate.name === name);
  assert(tool, `SolidCraft did not list ${name}.`);
  assert.equal(tool.plugin.version, expectedVersion);
  assert.equal(tool.plugin.effect, 'edit');
  const fields = tool.inputSchema.properties;
  assert.equal(fields.texture.oneOf.length, 101);
  assert(fields.texture.oneOf.every(option => option['x-solidcraft-image'] === `previews/${option.const}.png`));
  assert(fields.texture.oneOf.some(option => option.const === 'brick'));
  assert(!fields.texture.oneOf.some(option => option.const === 'staggered-bricks'));
  assert.deepEqual(fields.exclude_faces['x-solidcraft-selection'].accept, ['face']);
  assert.deepEqual(fields.include_faces['x-solidcraft-selection'].accept, ['face']);
  assert.deepEqual(fields.coverage.oneOf.map(option => option.const), ['whole-body', 'selected-surfaces', 'connected-fill']);
  for (const field of ['body', 'spacing', 'spacing_v', 'independent_spacing', 'offset_u', 'offset_v', 'rotation']) {
    assert(Object.hasOwn(fields, field), `MCP is missing the ${field} input.`);
  }

  const { faces } = resultOf(await call('execute', { command: 'model.faces', params: { body: 'Body1' } }));
  const wall = faces.find(face => face.plane_normal?.[0] > 0.99);
  assert(wall, 'No right wall was available to exclude.');
  const options = { body: [{ type: 'body', name: 'Body1' }], texture: 'brick', projection: 'outline-wrap',
    exclude_faces: [{ type: 'face', body: 'Body1', index: wall.index, point: wall.point }],
    spacing: 9.5, independent_spacing: true, spacing_v: 5.75, offset_u: 0.25, offset_v: -0.125,
    rotation: 90, depth: 0.7, resolution: 1.3, keep_caps: true };
  const missingBody = await call(name, { ...options, body: [null] });
  assert(missingBody.isError && /Select exactly one body\.|params\.body\b/.test(JSON.stringify(missingBody.content)),
    'MCP did not explain how to correct the missing body selection.');
  const invalid = await call(name, { ...options, spacing_v: 0 });
  assert(invalid.isError && JSON.stringify(invalid.content).includes('spacing_v'), 'MCP accepted zero tile height.');
  const wrongFace = await call(name, { ...options, exclude_faces: [{ type: 'face', body: 'Other', index: wall.index }] });
  assert(wrongFace.isError && JSON.stringify(wrongFace.content).includes('selected for texturing'), 'MCP accepted a face from another body.');
  const allFaces = faces.map(({ index, point }) => ({ type: 'face', body: 'Body1', index, point }));
  const empty = await call(name, { ...options, exclude_faces: allFaces });
  assert(empty.isError && /all surfaces are excluded/i.test(JSON.stringify(empty.content)),
    'Whole-body texturing with every face excluded silently baked a smooth copy.');
  const missingFace = { ...allFaces[0], index: Math.max(...faces.map(f => f.index)) + 1 };
  const staleCopy = await call(name, { ...options, depth: 0, exclude_faces: [missingFace] });
  assert(staleCopy.isError && /face is missing/i.test(JSON.stringify(staleCopy.content)),
    'Zero depth accepted an obsolete CAD reference.');
  assert.deepEqual(await bodies(), ['Body1']);
  const copy = resultOf(await call(name, { ...options, depth: 0, exclude_faces: allFaces }));
  assert.equal(copy.result.name, 'Textured Body1');
  await execute('edit.undo');
  assert.deepEqual(await bodies(), ['Body1']);
  const { result } = resultOf(await call(name, options));
  assert.equal(result.name, 'Textured Body1');
  assert(!result.preview && result.triangles > 0);
  assert.deepEqual((await bodies()).sort(), ['Body1', 'Textured Body1']);
  resultOf(await call('execute', { command: 'edit.undo', params: {} }));
  assert.deepEqual(await bodies(), ['Body1']);

  const top = faces.find(face => face.plane_normal?.[2] > 0.99);
  assert(top, 'No top face was available to texture.');
  const topPick = { type: 'face', body: 'Body1', index: top.index, point: top.point };
  const selected = { ...options, coverage: 'selected-surfaces', projection: 'planar-xy', rotation: 0 };
  const missingSurface = await call(name, selected);
  assert(missingSurface.isError && /include_faces|surface/i.test(JSON.stringify(missingSurface.content)));
  const fill = { ...selected, coverage: 'connected-fill', include_faces: [topPick] };
  // Even an existing index may now refer to a different wall after import.
  const indexOnly = { type: 'face', body: 'Body1', index: top.index };
  // Hidden picks left over from a previous mode are inactive for whole-body.
  for (const exclude_faces of [[], options.exclude_faces]) {
    const whole = resultOf(await call(name, { ...options, coverage: 'whole-body',
      include_faces: [indexOnly], exclude_faces }));
    assert.equal(whole.result.name, 'Textured Body1');
    await execute('edit.undo');
    assert.deepEqual(await bodies(), ['Body1']);
  }
  for (const invalidMask of [
    { ...selected, include_faces: [indexOnly] },
    { ...selected, include_faces: [topPick, indexOnly], depth: 0 },
    { ...options, exclude_faces: [indexOnly] },
    { ...options, exclude_faces: [...options.exclude_faces, indexOnly], depth: 0 },
    { ...fill, include_faces: [indexOnly] },
    { ...fill, exclude_faces: [indexOnly] },
  ]) {
    const reply = await call(name, invalidMask);
    assert(reply.isError && /original pick point/i.test(JSON.stringify(reply.content)),
      'MCP accepted or failed to explain a face index without its original point.');
    assert.deepEqual(await bodies(), ['Body1']);
  }
  const inconsistent = { ...topPick, point: wall.point };
  for (const exclude_faces of [[], options.exclude_faces]) {
    const outside = { ...topPick, point: [1000, 1000, 1000] };
    const invalidSeed = await call(name, { ...fill, exclude_faces, include_faces: [outside] });
    assert(invalidSeed.isError && /fill point no longer lies on the selected body/i.test(JSON.stringify(invalidSeed.content)),
      'Connected fill did not identify an off-body point.');
    for (const seed of [inconsistent, { ...topPick, index: missingFace.index }]) {
      const reply = await call(name, { ...fill, exclude_faces, include_faces: [seed] });
      assert(reply.isError && /fill point does not match the selected face/i.test(JSON.stringify(reply.content)),
        'Connected fill did not identify a mismatched point on the body.');
    }
  }
  for (const invalidMask of [
    { ...selected, include_faces: [inconsistent] },
    { ...options, exclude_faces: [inconsistent] },
  ]) {
    const reply = await call(name, invalidMask);
    assert(reply.isError && /pick point does not match the selected CAD face/i.test(JSON.stringify(reply.content)),
      'An exact CAD mask accepted a point from a different face.');
  }
  // The right wall meets the top at z=10. A normal ray for the stale
  // top index alone would accept a click 0.04 mm down the right wall.
  const nearEdge = { ...topPick, point: [22, 8, 9.96] };
  for (const settings of [
    { ...selected, include_faces: [nearEdge], exclude_faces: [] },
    { ...options, exclude_faces: [nearEdge] },
    { ...fill, include_faces: [nearEdge], exclude_faces: [] },
    { ...fill, include_faces: [nearEdge] },
  ]) {
    const reply = await call(name, settings);
    assert(reply.isError && /point does not match/i.test(JSON.stringify(reply.content)),
      'A nearby wall was mistaken for the selected face.');
  }
  assert.deepEqual(await bodies(), ['Body1']);
  for (const settings of [{ ...selected, include_faces: [topPick] }, fill]) {
    const baked = resultOf(await call(name, settings)).result;
    const mesh = resultOf(await call('execute', { command: 'model.mesh', params: { body: baked.name } }));
    assert(mesh.positions.some(([, , z]) => z > 10.06), `No top relief for ${settings.coverage}.`);
    assert(mesh.positions.every(([x, y, z]) => x >= -1e-5 && x <= 22.00001 && y >= -1e-5 && y <= 16.00001 && z >= -1e-5),
      `Relief leaked beyond the top for ${settings.coverage}.`);
    resultOf(await call('execute', { command: 'edit.undo', params: {} }));
    assert.deepEqual(await bodies(), ['Body1']);
  }
  const topOnly = { ...selected, exclude_faces: [], include_faces: [topPick] };
  const compareMesh = async settings => {
    const { result } = resultOf(await call(name, settings));
    const mesh = await execute('model.mesh', { body: result.name });
    await execute('edit.undo');
    return mesh;
  };
  const alone = await compareMesh(topOnly);

  // At 45 degrees a cylinder's display chord can be 0.038 mm inside
  // the wall, yet an axis-aligned probe travels 0.054 mm to reach it.
  // A stale bottom-cap pick would look closer at 0.048 mm.
  const drum = 'Drum';
  await execute('solid.cylinder', { radius: 20, height: 20, body_name: drum });
  const drumFaces = (await execute('model.faces', { body: drum })).faces;
  const bottom = drumFaces.find(face => face.plane_normal?.[2] < -0.99);
  const x = (20 - 0.038) / Math.SQRT2;
  const chord = { type: 'face', body: drum, index: bottom.index, point: [x, x, 0.048] };
  for (const coverage of ['selected-surfaces', 'connected-fill']) {
    const reply = await call(name, { ...topOnly, coverage, body: [{ type: 'body', name: drum }], include_faces: [chord] });
    assert(reply.isError && /point does not match/i.test(JSON.stringify(reply.content)),
      'An ambiguous display chord selected the cap instead of rejecting the stale pick.');
  }
  const side = drumFaces.find(face => face.surface_type === 'cylinder');
  const drumWall = point => compareMesh({ ...topOnly, body: [{ type: 'body', name: drum }],
    projection: 'cylindrical', depth: 0.1, resolution: 1.6, include_faces: [{ ...chord, index: side.index, point }] });
  assert.deepEqual(await drumWall([x, x, 10]), await drumWall(side.point),
    'An interior display chord should select the same cylindrical wall as its exact CAD point.');
  await execute('edit.undo');
  assert.deepEqual(await bodies(), ['Body1']);

  // Use directly overlapping independent bodies so every ray can report
  // several hits and the result cannot be inferred from its frontmost hit.
  for (let i = 0; i < 24; i++) {
    const pad = 1 + i * 0.25;
    await execute('solid.box', { length: 22 + 2 * pad, width: 16 + 2 * pad, height: 10 + 2 * pad,
      corner: [-pad, -pad, -pad], body_name: `Enclosure ${i + 1}` });
  }
  assert.equal((await bodies()).length, 25);
  const crowded = await compareMesh(topOnly);
  assert.deepEqual(crowded, alone, 'Unrelated bodies changed the CAD mask or its mesh.');
  // The host reduces the ray batch size as visible bodies accumulate.
  // Every point must still be checked when all 128 slots are occupied.
  const topPicks = Array.from({ length: 128 }, (_, i) =>
    ({ ...topPick, point: [3 + i % 16, 3 + Math.floor(i / 16), 10] }));
  const filled = await compareMesh({ ...topOnly, coverage: 'connected-fill', include_faces: topPicks, fill_angle: 12 });
  assert.deepEqual(filled, alone, 'A full list of fill seeds changed the top face mask in a crowded scene.');

  const panel = 'Thin panel';
  await execute('solid.box', { length: 4, width: 4, height: 0.04, corner: [60, 0, 0], body_name: panel });
  const panelFaces = (await execute('model.faces', { body: panel })).faces;
  const topPanel = panelFaces.find(face => face.plane_normal?.[2] > 0.99);
  const bottomPanel = panelFaces.find(face => face.plane_normal?.[2] < -0.99);
  const panelOptions = { ...selected, body: [{ type: 'body', name: panel }], exclude_faces: [], depth: 0.01, spacing: 2 };
  const wrongCap = { type: 'face', body: panel, index: topPanel.index, point: bottomPanel.point };
  const rightCap = { ...wrongCap, point: topPanel.point };
  // The last pick must be checked against its own rays, even across a
  // batch boundary and when all the picks refer to the same face ID.
  const staleLast = [...Array(66).fill(rightCap), wrongCap];
  const beforePanel = await bodies();
  for (const invalidMask of [
    { ...panelOptions, include_faces: [wrongCap] },
    { ...panelOptions, include_faces: staleLast },
    { ...panelOptions, coverage: 'whole-body', exclude_faces: [wrongCap] },
  ]) {
    const reply = await call(name, invalidMask);
    assert(reply.isError && /pick point does not match the selected CAD face/i.test(JSON.stringify(reply.content)),
      'An exact CAD mask accepted a point from the opposite thin cap.');
  }
  const staleFill = await call(name, { ...panelOptions, coverage: 'connected-fill', include_faces: staleLast });
  assert(staleFill.isError && /fill point does not match the selected face/i.test(JSON.stringify(staleFill.content)),
    'Connected fill accepted a later point on the wrong side of a thin wall.');
  assert.deepEqual(await bodies(), beforePanel);
  const thinMesh = await compareMesh({ ...panelOptions, include_faces: [rightCap] });
  assert(thinMesh.positions.some(([, , z]) => z > 0.043), 'BumpMesh rejected or lost a valid thin cap pick.');

  const slot = narrowSlot();
  await execute('timeline.add', { feature: { type: 'mesh_import', component: 0, name: slot.name,
    body_names: [slot.name], file: 'Synthetic narrow-slot regression', meshes: [slot] } });
  const beforeSlot = await bodies();
  const slotOptions = { body: [{ type: 'body', name: slot.name }], texture: 'twill', projection: 'planar-yz',
    spacing: 6, depth: 0.25, resolution: 0.75, keep_caps: true };
  const crossing = await call(name, slotOptions);
  assert(crossing.isError && /intersecting surfaces/i.test(JSON.stringify(crossing.content)),
    'BumpMesh let intersecting slot walls bake.');
  assert.deepEqual(await bodies(), beforeSlot);
  const unsupportedOutline = await call(name, { ...slotOptions, projection: 'outline-wrap', depth: 0.03 });
  assert(unsupportedOutline.isError && /Choose Cylindrical projection/.test(JSON.stringify(unsupportedOutline.content)),
    'An unsupported concave outline did not give an actionable error.');
  assert.deepEqual(await bodies(), beforeSlot);
  assert((await compareMesh({ ...slotOptions, projection: 'cylindrical', depth: 0.03 })).triangles.length > 44);
  console.log('Verified exact masks in a crowded scene, transactional slot intersection rejection, and concave wrap guidance.');
  console.log(`Verified ${name} through SolidCraft MCP discovery, validation, bake and undo.`);
} finally {
  clearTimeout(deadline);
  child.stdin.end();
  child.stdout.destroy();
}
