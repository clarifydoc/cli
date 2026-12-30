// Builds the WebAssembly readers in native/ (Rust over the tree-sitter runtime and one grammar) and writes each
// module beside its crate (native/go-reader.wasm), where it is committed: a CLI build copies it to dist/native/
// (copy-grammars.mjs) and needs no Rust. Run it after changing a crate, and bump the crate's READER_VERSION with the
// TypeScript constant that checks it when what the reader emits changes.
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target) and the wasi-sdk
// release below for the C parts (the tree-sitter runtime and the grammar): WASI_SDK_PATH, else the copy the
// tree-sitter CLI keeps in ~/.cache/tree-sitter/wasi-sdk (`tree-sitter build --wasm` fetches it). Both are pinned
// because the committed module is compared with a fresh build in CI (scripts/check-native.mjs). Each module carries the
// hash of the sources it was built from (`sourcesHash`), so any change to them, this file included, asks for a rebuild;
// a crate the module does not link is none of them.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { building, buildModule, cargoHome } from "./lib/build-module.mjs";
import { NATIVE_READERS } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASI_SDK = "34.0";

building("build-native", () => {
  const sdk = process.env.WASI_SDK_PATH ?? join(homedir(), ".cache", "tree-sitter", "wasi-sdk");
  if (!existsSync(join(sdk, "bin", "clang"))) throw new Error(`no wasi-sdk at ${sdk}: set WASI_SDK_PATH, or run \`tree-sitter build --wasm\` once to fetch one`);
  const version = readFileSync(join(sdk, "VERSION"), "utf8").split("\n")[0].trim();
  if (version !== WASI_SDK) throw new Error(`the wasi-sdk at ${sdk} is ${version}, the modules are built with ${WASI_SDK}: set WASI_SDK_PATH to that release`);
  const compiler = {
    CC_wasm32_wasip1: join(sdk, "bin", "clang"),
    AR_wasm32_wasip1: join(sdk, "bin", "llvm-ar"),
    // An assert message names its source file: spelled from fixed roots, as `buildModule` does for the Rust sources.
    CFLAGS_wasm32_wasip1: `--sysroot=${join(sdk, "share", "wasi-sysroot")} -O3 -ffile-prefix-map=${cargoHome()}=/cargo -ffile-prefix-map=${root}=/cli`,
  };
  for (const { name } of NATIVE_READERS) buildModule(root, name, compiler);
});
