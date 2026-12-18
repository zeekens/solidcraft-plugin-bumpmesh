// SPDX-License-Identifier: AGPL-3.0-only
// Test the real adapter with a synthetic runtime. No SolidCraft document needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adapter = new WebAssembly.Module(readFileSync(process.argv[2]));
const memory = new WebAssembly.Memory({ initial: 96 });
const view = new DataView(memory.buffer);
let next, start;
const unexpected = () => assert.fail('Diagnostics must never send a command or validate a mesh');
const { exports: streams } = new WebAssembly.Instance(adapter, {
  javy: {
    memory,
    cabi_realloc(old, oldSize, alignment, size) {
      assert.equal(old, 0);
      next = Math.ceil(next / alignment) * alignment;
      next += size;
      return next - size;
    },
    _start: () => start(),
  },
  'mesh-validator': {
    __stack_pointer: new WebAssembly.Global({ value: 'i32', mutable: true }, 0),
    mesh_workspace_size: unexpected,
    check_mesh: unexpected,
  },
  'craft:plugin/commands@0.2.0': { run: unexpected },
  'craft:plugin/control@0.2.0': { cancelled: () => 0 },
});

function write(fd, text) {
  const bytes = new TextEncoder().encode(text);
  new Uint8Array(memory.buffer, 64, bytes.length).set(bytes);
  view.setUint32(16, 64, true);
  view.setUint32(20, bytes.length, true);
  const status = streams.fd_write(fd, 16, 1, 24);
  if (!status) assert.equal(view.getUint32(24, true), bytes.length);
  return status;
}

function execute(callback, error) {
  next = 2 ** 21;
  start = callback;
  const result = streams['craft:plugin/entry@0.2.0#execute'](0, 0, 0, 0);
  assert.equal(view.getUint8(result), Number(error));
  if (error) assert.equal(view.getUint8(result + 4), 4);
  const record = result + (error ? 16 : 4);
  const offset = view.getUint32(record, true);
  const length = view.getUint32(record + 4, true);
  return new TextDecoder().decode(new Uint8Array(memory.buffer, offset, length));
}

// Both former request prefixes must be handled verbatim as error text.
for (const message of ['\0BMQ\x01\0\0\0x{}', '\0BMA' + '\0'.repeat(12), 'Invalid mesh']) {
  assert.equal(execute(() => assert.equal(write(2, message), 0), true), message);
}
for (const message of ['Failed', 'x'.repeat(4097)]) {
  execute(() => {
    assert.equal(write(1, '{}'), 0);
    assert.equal(write(2, message), 0);
  }, true);
}
execute(() => {
  assert.equal(write(1, '{}'), 0);
  assert.equal(write(1, 'x'.repeat(1048576)), 27);
}, true);
assert.equal(execute(() => assert.equal(write(1, '{}'), 0), false), '{}');
console.log('Stream isolation and result checks passed.');
