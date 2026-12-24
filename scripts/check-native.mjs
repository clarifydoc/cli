// Compares the modules `scripts/build-native.mjs` just built (native/<name>.wasm) with the committed ones, and fails
// when a committed module is not what the sources give:
//
//   node scripts/check-native.mjs <folder of .go and .rs files>...
//
// The module's stamp says which sources it was built from, and equal bytes settle the rest. A compiler on another
// system may give other bytes for the same sources (Rust's module built on Linux and on macOS has the same size and
// other bytes), so a module with the right stamp and other bytes passes when it reads every source file in the folders
// to the same JSON.
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WASI } from "node:wasi";
import { NATIVE_READERS, sourcesHash, stampOf } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
/** What each module reads. */
const EXTENSIONS = { "go-reader": ".go", "rust-reader": ".rs" };
/** Fewer files than this say too little about a module. */
const ENOUGH = 500;

function sourcesUnder(folder, extension) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(extension))
    .map((e) => join(e.parentPath, e.name));
}

/** Reads a file with the module's bytes: the JSON as bytes, or why there is none. */
function readerOf(bytes) {
  const module = new WebAssembly.Module(bytes);
  let x = null;
  const start = () => {
    const wasi = new WASI({ version: "preview1" });
    const instance = new WebAssembly.Instance(module, wasi.getImportObject());
    wasi.initialize(instance);
    return instance.exports;
  };
  return (source) => {
    x ??= start();
    const ptr = x.alloc(Math.max(source.length, 1));
    try {
      new Uint8Array(x.memory.buffer, ptr, source.length).set(source);
      const status = x.read_source(ptr, source.length);
      const result = status === 0 ? Buffer.from(new Uint8Array(x.memory.buffer, x.result_ptr(), x.result_len())) : Buffer.from(`status ${status}`);
      x.dealloc(ptr, Math.max(source.length, 1));
      return result;
    } catch (err) {
      // A trap leaves the module's stack where it stopped: the next file gets a new instance.
      x = null;
      return Buffer.from(`trap: ${err.message}`);
    }
  };
}

const folders = process.argv.slice(2);
const sources = sourcesHash(root);
let failed = false;
const fail = (name, why) => {
  failed = true;
  console.error(`check-native: native/${name}.wasm is out of date: ${why}. Run 'node scripts/build-native.mjs' and commit the result.`);
};
for (const { name } of NATIVE_READERS) {
  const built = readFileSync(join(root, "native", `${name}.wasm`));
  const committed = execFileSync("git", ["show", `HEAD:./native/${name}.wasm`], { cwd: root, maxBuffer: 1 << 28 });
  if (built.equals(committed)) {
    console.log(`check-native: ${name}: the same bytes`);
    continue;
  }
  if (stampOf(new WebAssembly.Module(committed)) !== sources) {
    fail(name, "it was built from other sources");
    continue;
  }
  const [readCommitted, readBuilt] = [readerOf(committed), readerOf(built)];
  const files = folders.flatMap((folder) => sourcesUnder(folder, EXTENSIONS[name]));
  if (files.length < ENOUGH) {
    failed = true;
    console.error(`check-native: ${name}: other bytes, and only ${files.length} ${EXTENSIONS[name]} files to compare what it reads (${ENOUGH} needed)`);
    continue;
  }
  const other = files.filter((file) => {
    const source = readFileSync(file);
    return !readCommitted(source).equals(readBuilt(source));
  });
  if (other.length > 0) fail(name, `it reads ${other.length} of ${files.length} files differently (${other.slice(0, 3).join(", ")})`);
  else console.log(`check-native: ${name}: other bytes, the same reading of ${files.length} files`);
}
process.exit(failed ? 1 : 0);
