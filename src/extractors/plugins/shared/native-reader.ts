import { checkNativeVersion, nativeInstance, type NativeExports } from "../../../core/native-module.js";

/**
 * The JavaScript side of a WebAssembly reader (`native/<name>/`, Rust over the tree-sitter runtime and one grammar):
 * loads `native/<name>.wasm` on the first read (core/native-module.ts), writes the source into the module and parses the JSON it hands back.
 * The exports are `native/reader-core/src/abi.rs`'s, the same for every module.
 */

interface ReaderExports extends NativeExports {
  reader_version(): number;
  read_source(ptr: number, len: number): number;
  result_ptr(): number;
  result_len(): number;
}

/** The module's exports; `expected` is the crate's `READER_VERSION`, so a module built from other sources is refused. */
function load(name: string, expected: number): ReaderExports {
  const { exports } = nativeInstance<ReaderExports>(name);
  checkNativeVersion(name, exports.reader_version(), expected);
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
