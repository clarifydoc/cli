// Builds the modules of the engine in Rust (`ENGINE_MODULES`: native/linker.wasm, native/file-reader.wasm), which
// `CLARIFYDOC_ENGINE=rust` and `both` run. They are not committed and not published: TypeScript does the work by
// default, and whoever wants the other engine builds it here. A CLI build copies them to dist/native/ where they are
// there (copy-grammars.mjs).
//
//   node scripts/build-engine.mjs                 every module
//   node scripts/build-engine.mjs file-reader     only the modules named
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target), and no C compiler.
// A module carries the hash of its sources (`sourcesHash`), as the readers do: a test fails on an old one.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { building, buildModule } from "./lib/build-module.mjs";
import { ENGINE_MODULES } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

building("build-engine", () => {
  const asked = process.argv.slice(2);
  const unknown = asked.filter((name) => !ENGINE_MODULES.includes(name));
  if (unknown.length > 0) throw new Error(`no module ${unknown.join(", ")}: ${ENGINE_MODULES.join(", ")}`);
  for (const name of asked.length > 0 ? asked : ENGINE_MODULES) buildModule(root, name);
});
