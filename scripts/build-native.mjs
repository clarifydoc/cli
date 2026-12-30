// Builds the WebAssembly readers in native/ (Rust over the tree-sitter runtime and one grammar) and writes each
// module beside its crate (native/go-reader.wasm), where it is committed: a CLI build copies it to dist/native/
// (copy-grammars.mjs) and needs no Rust. Run it after changing a crate, and bump the crate's READER_VERSION with the
// TypeScript constant that checks it when what the reader emits changes.
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target) and the wasi-sdk
// release scripts/lib/wasi-sdk.mjs names, for the C parts (the tree-sitter runtime and the grammar). Both are pinned
// because the committed module is compared with a fresh build in CI (scripts/check-native.mjs). Each module carries the
// hash of the sources it was built from (`sourcesHash`), so any change to them, this file included, asks for a rebuild;
// a crate the module does not link is none of them.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { building, buildModule } from "./lib/build-module.mjs";
import { wasiCompiler } from "./lib/wasi-sdk.mjs";
import { NATIVE_READERS } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

building("build-native", () => {
  const compiler = wasiCompiler(root);
  for (const { name } of NATIVE_READERS) buildModule(root, name, compiler);
});
