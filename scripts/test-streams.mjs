// SPDX-License-Identifier: AGPL-3.0-only
// Test the real adapter with a synthetic runtime. No SolidCraft document needed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const adapter = new WebAssembly.Module(readFileSync(process.argv[2]));
const memory = new WebAssembly.Memory({ initial: 256 });
const view = new DataView(memory.buffer);
const validator = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(process.argv[3])), {
  javy: { memory },
}).exports;
let next, start, requests = 0, checks = 0;
const decode = (ptr, size) => new TextDecoder().decode(new Uint8Array(memory.buffer, ptr, size));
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
    ...validator,
    check_mesh(...args) {
      checks++;
      return validator.check_mesh(...args);
    },
  },
  'craft:plugin/commands@0.2.0': {
    run(name, nameLength, args, argsLength, result) {
      requests++;
      assert.equal(decode(name, nameLength), 'plugin.preview');
      assert.equal(decode(args, argsLength), '{}');
      const reply = new TextEncoder().encode('{"preview":true}');
      const ptr = streams.cabi_import_realloc(0, 0, 1, reply.length);
      new Uint8Array(memory.buffer, ptr, reply.length).set(reply);
      view.setUint8(result, 0);
      view.setUint32(result + 4, ptr, true);
      view.setUint32(result + 8, reply.length, true);
    },
  },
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
  return decode(offset, length);
}

function readReply() {
  view.setUint32(16, 512, true);
  view.setUint32(20, 128, true);
  assert.equal(streams.fd_read(0, 16, 1, 24), 0);
  return decode(512, view.getUint32(24, true));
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
assert.equal(requests, 0);
assert.equal(checks, 0);

execute(() => {
  const name = new TextEncoder().encode('plugin.preview');
  const args = new TextEncoder().encode('{}');
  view.setUint32(64, name.length, true);
  new Uint8Array(memory.buffer, 68, name.length).set(name);
  new Uint8Array(memory.buffer, 68 + name.length, args.length).set(args);
  assert.equal(streams.bumpmesh_command(64, 5), 28); // Truncated name.
  assert.equal(streams.bumpmesh_command(64, 4 + name.length + args.length), 0);
  assert.equal(requests, 1);
  assert.equal(readReply(), '\0{"preview":true}');
  assert.equal(readReply(), '');

  // One valid triangle, then the same packet with a nonzero reserved word.
  new Uint32Array(memory.buffer, 64, 4).set([0, 3, 1, 0]);
  new Float64Array(memory.buffer, 80, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  new Uint32Array(memory.buffer, 152, 3).set([0, 1, 2]);
  assert.equal(streams.bumpmesh_validate(64, 100), 0);
  assert.equal(readReply(), '\0');
  view.setUint32(64, 1, true);
  assert.equal(streams.bumpmesh_validate(64, 100), 0);
  assert.equal(readReply(), '\x03');
  assert.equal(checks, 2);
  assert.equal(requests, 1);
  assert.equal(write(1, '{}'), 0);
}, false);
console.log('Stream isolation, command and mesh validation checks passed.');
