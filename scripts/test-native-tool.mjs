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
const deadline = setTimeout(() => child.kill(), 45_000);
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
  assert(fields.texture.oneOf.some(option => option.const === 'staggered-bricks'));
  for (const field of ['body', 'spacing', 'spacing_v', 'independent_spacing', 'offset_u', 'offset_v', 'rotation']) {
    assert(Object.hasOwn(fields, field), `MCP is missing the ${field} input.`);
  }

  const options = { body: [{ type: 'body', name: 'Body1' }], texture: 'staggered-bricks', projection: 'outline-wrap',
    spacing: 9.5, independent_spacing: true, spacing_v: 5.75, offset_u: 0.25, offset_v: -0.125,
    rotation: 90, depth: 0.7, resolution: 1.3, keep_caps: true };
  const missingBody = await call(name, { ...options, body: [null] });
  assert(missingBody.isError && /Select exactly one body\.|params\.body\b/.test(JSON.stringify(missingBody.content)),
    'MCP did not explain how to correct the missing body selection.');
  const invalid = await call(name, { ...options, spacing_v: 0 });
  assert(invalid.isError && JSON.stringify(invalid.content).includes('spacing_v'), 'MCP accepted zero tile height.');
  assert.deepEqual(await bodies(), ['Body1']);
  const { result } = resultOf(await call(name, options));
  assert.equal(result.name, 'Textured Body1');
  assert(!result.preview && result.triangles > 0);
  assert.deepEqual((await bodies()).sort(), ['Body1', 'Textured Body1']);
  resultOf(await call('execute', { command: 'edit.undo', params: {} }));
  assert.deepEqual(await bodies(), ['Body1']);
  console.log(`Verified ${name} through SolidCraft MCP discovery, validation, bake and undo.`);
} finally {
  clearTimeout(deadline);
  child.stdin.end();
  child.stdout.destroy();
}
