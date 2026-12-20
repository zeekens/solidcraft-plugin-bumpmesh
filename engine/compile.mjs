// SPDX-License-Identifier: AGPL-3.0-only
// Compile once with the same wasm32 QuickJS build that will read the bytecode.
// No native Javy CLI, VM memory snapshot or access to the build host's WASI.
import { readFileSync, writeFileSync } from 'node:fs';

const [compiler, bundle, output] = process.argv.slice(2);
const unavailable = () => { throw new Error('Unexpected compiler I/O'); };
const memory = () => new DataView(guest.memory.buffer);
const { exports: guest } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(compiler)), {
  wasi_snapshot_preview1: {
    bumpmesh_command: unavailable,
    bumpmesh_validate: unavailable,
    // Rust hash table initialization, as in streams.wat. No cryptographic use.
    random_get(address, length) {
      new Uint8Array(guest.memory.buffer, address, length).fill(0);
      return 0;
    },
    environ_get: () => 0,
    environ_sizes_get(count, size) {
      memory().setUint32(count, 0, true);
      memory().setUint32(size, 0, true);
      return 0;
    },
    clock_time_get(id, precision, address) {
      memory().setBigUint64(address, 0n, true);
      return 0;
    },
    fd_prestat_get: () => 8,
    fd_prestat_dir_name: () => 8,
    fd_fdstat_get: () => 8,
    fd_close: unavailable,
    fd_seek: unavailable,
    fd_read: unavailable,
    fd_write: unavailable,
    proc_exit: unavailable,
  },
});

guest._start();
const source = readFileSync(bundle);
const ptr = guest.cabi_realloc(0, 0, 1, source.length);
new Uint8Array(guest.memory.buffer, ptr, source.length).set(source);
const record = guest['compile-src'](ptr, source.length);
const [status, offset, length] = new Uint32Array(guest.memory.buffer, record, 3);
const bytes = new Uint8Array(guest.memory.buffer, offset, length);
if (status || !length) throw new Error(new TextDecoder().decode(bytes) || 'Empty QuickJS bytecode');
writeFileSync(output, bytes);
