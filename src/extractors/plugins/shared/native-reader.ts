import { checkNativeVersion, nativeInstance, textWriter, type NativeExports } from "../../../core/native-module.js";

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

const decoder = new TextDecoder();

/** Reads normalized source with the module `name`, which is loaded on the first call and kept with one input buffer. */
export function nativeReader<Raw>(name: string, version: number): (text: string) => Raw {
  let kept: { x: ReaderExports; put: ReturnType<typeof textWriter> } | null = null;
  return (text) => {
    if (!kept) {
      const x = load(name, version);
      kept = { x, put: textWriter(x) };
    }
    const { x, put } = kept;
    const { ptr, length } = put(text);
    let status: number;
    try {
      status = x.read_source(ptr, length);
    } catch (err) {
      // A trap (a file nested deeper than the stack) leaves the module's own stack where it stopped: the next file gets a new instance.
      kept = null;
      throw err;
    }
    if (status !== 0) throw new Error(`${name} returned no tree`);
    return JSON.parse(decoder.decode(new Uint8Array(x.memory.buffer, x.result_ptr(), x.result_len()))) as Raw;
  };
}
