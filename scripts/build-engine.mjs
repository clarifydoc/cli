// Builds the modules of the engine in Rust (`ENGINE_MODULES`: native/linker.wasm, native/file-reader.wasm,
// native/file-bash.wasm), which `CLARIFYDOC_ENGINE=rust` and `both` run. They are not committed and not published:
// TypeScript does the work by default, and whoever wants the other engine builds it here. A CLI build copies them to
// dist/native/ where they are there (copy-grammars.mjs).
//
//   node scripts/build-engine.mjs                 every module
//   node scripts/build-engine.mjs file-reader     only the modules named
//   node scripts/build-engine.mjs file-reader-trial   the reader with a language for tests (native/file-reader/src/trial.rs)
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target), and for a module with a
// grammar in it the wasi-sdk (lib/wasi-sdk.mjs).
// A module carries the hash of its sources (`sourcesHash`), as the readers do: a test fails on an old one.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { building, buildModule } from "./lib/build-module.mjs";
import { wasiCompiler } from "./lib/wasi-sdk.mjs";
import { ENGINE_MODULES, holdsC, TRIAL_MODULES } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

building("build-engine", () => {
  const asked = process.argv.slice(2);
  const known = [...ENGINE_MODULES, ...TRIAL_MODULES];
  const unknown = asked.filter((name) => !known.includes(name));
  if (unknown.length > 0) throw new Error(`no module ${unknown.join(", ")}: ${known.join(", ")}`);
  for (const name of asked.length > 0 ? asked : ENGINE_MODULES) buildModule(root, name, holdsC(root, name) ? wasiCompiler(root) : {});
});
