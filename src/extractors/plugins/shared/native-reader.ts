import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * The JavaScript side of a WebAssembly reader (`native/<name>/`, Rust over the tree-sitter runtime and one grammar):
 * loads `native/<name>.wasm` on the first read, writes the source into the module and parses the JSON it hands back.
 * The exports are `native/reader-core/src/abi.rs`'s, the same for every module.
 */

interface ReaderExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  reader_version(): number;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
  read_source(ptr: number, len: number): number;
  result_ptr(): number;
  result_len(): number;
}

/**
 * The WASI calls the module imports, answered without a file system or an environment: the reader reads only the
 * buffer it is handed. A write (a Rust panic message) is dropped and an exit throws, so a failing file reads as a
 * parser error.
 */
function wasiImports(module: string, memory: () => WebAssembly.Memory): WebAssembly.ModuleImports {
  const EBADF = 8;
  return {
    environ_get: () => 0,
    environ_sizes_get: (count: number, size: number) => {
      const view = new DataView(memory().buffer);
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    clock_time_get: (_id: number, _precision: bigint, out: number) => {
      new DataView(memory().buffer).setBigUint64(out, 0n, true);
      return 0;
    },
    random_get: (ptr: number, len: number) => {
      new Uint8Array(memory().buffer, ptr, len).fill(0);
      return 0;
    },
    fd_close: () => EBADF,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    fd_seek: () => EBADF,
    fd_write: (_fd: number, iovs: number, count: number, written: number) => {
      const view = new DataView(memory().buffer);
      let total = 0;
      for (let i = 0; i < count; i++) total += view.getUint32(iovs + i * 8 + 4, true);
      view.setUint32(written, total, true);
      return 0;
    },
    proc_exit: (code: number) => {
      throw new Error(`${module} exited with ${code}`);
    },
  };
}

/** The module beside the bundle (`dist/native/`, scripts/copy-grammars.mjs), else the source tree's. */
function modulePath(name: string): string {
  const bundled = fileURLToPath(new URL(`./native/${name}.wasm`, import.meta.url));
  if (existsSync(bundled)) return bundled;
  return fileURLToPath(new URL(`../../../../native/${name}.wasm`, import.meta.url));
}

/** The module's exports; `expected` is the crate's `READER_VERSION`, so a module built from other sources is refused. */
function load(name: string, expected: number): ReaderExports {
  const module = new WebAssembly.Module(readFileSync(modulePath(name)));
  let exports: ReaderExports | null = null;
  const made = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasiImports(name, () => exports!.memory) });
  exports = made.exports as unknown as ReaderExports;
  exports._initialize?.();
  const version = exports.reader_version();
  if (version !== expected) throw new Error(`${name} module is version ${version}, expected ${expected}`);
  return exports;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Reads normalized source with the module `name`, which is loaded on the first call and kept with one input buffer. */
export function nativeReader<Raw>(name: string, version: number): (text: string) => Raw {
  let instance: ReaderExports | null = null;
  let buffer = { ptr: 0, size: 0 };
  return (text) => {
    const x = (instance ??= load(name, version));
    // UTF-8 takes at most three bytes per UTF-16 code unit.
    const need = Math.max(text.length * 3, 1);
    if (need > buffer.size) {
      if (buffer.size > 0) x.dealloc(buffer.ptr, buffer.size);
      const size = Math.max(need, 1 << 16);
      buffer = { ptr: x.alloc(size), size };
    }
    const { written } = encoder.encodeInto(text, new Uint8Array(x.memory.buffer, buffer.ptr, buffer.size));
    let status: number;
    try {
      status = x.read_source(buffer.ptr, written);
    } catch (err) {
      // A trap (a file nested deeper than the stack) leaves the module's own stack where it stopped: the next file gets a new instance.
      instance = null;
      buffer = { ptr: 0, size: 0 };
      throw err;
    }
    if (status !== 0) throw new Error(`${name} returned no tree`);
    return JSON.parse(decoder.decode(new Uint8Array(x.memory.buffer, x.result_ptr(), x.result_len()))) as Raw;
  };
}
