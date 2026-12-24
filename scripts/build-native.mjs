// Builds the WebAssembly readers in native/ (Rust over the tree-sitter runtime and one grammar) and writes each
// module beside its crate (native/go-reader.wasm), where it is committed: a CLI build copies it to dist/native/
// (copy-grammars.mjs) and needs no Rust. Run it after changing a crate, and bump the crate's READER_VERSION with the
// TypeScript constant that checks it when what the reader emits changes.
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target) and the wasi-sdk
// release below for the C parts (the tree-sitter runtime and the grammar): WASI_SDK_PATH, else the copy the
// tree-sitter CLI keeps in ~/.cache/tree-sitter/wasi-sdk (`tree-sitter build --wasm` fetches it). Both are pinned
// because the committed module is compared with a fresh build in CI (scripts/check-native.mjs). Each module carries the
// hash of the sources it was built from (`sourcesHash`), so any change to them, this file included, asks for a rebuild.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NATIVE_READERS, sourcesHash, stamped } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASI_SDK = "34.0";

const sdk = process.env.WASI_SDK_PATH ?? join(homedir(), ".cache", "tree-sitter", "wasi-sdk");
if (!existsSync(join(sdk, "bin", "clang"))) {
  console.error(`build-native: no wasi-sdk at ${sdk} — set WASI_SDK_PATH, or run \`tree-sitter build --wasm\` once to fetch one.`);
  process.exit(1);
}
const sdkVersion = readFileSync(join(sdk, "VERSION"), "utf8").split("\n")[0].trim();
if (sdkVersion !== WASI_SDK) {
  console.error(`build-native: the wasi-sdk at ${sdk} is ${sdkVersion}, the modules are built with ${WASI_SDK} — set WASI_SDK_PATH to that release.`);
  process.exit(1);
}
// rustup installs cargo in ~/.cargo/bin, which a shell profile puts on PATH and a spawned node may not have.
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const env = {
  ...process.env,
  PATH: [join(cargoHome, "bin"), process.env.PATH].filter(Boolean).join(process.platform === "win32" ? ";" : ":"),
  CC_wasm32_wasip1: join(sdk, "bin", "clang"),
  AR_wasm32_wasip1: join(sdk, "bin", "llvm-ar"),
  CFLAGS_wasm32_wasip1: `--sysroot=${join(sdk, "share", "wasi-sysroot")} -O3 -ffile-prefix-map=${cargoHome}=/cargo -ffile-prefix-map=${root}=/cli`,
  // Panic and assert messages name source files: spelled from fixed roots, the module holds no local path and is the
  // same bytes on every machine.
  RUSTFLAGS: [process.env.RUSTFLAGS, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/cli`, `--remap-path-prefix=${homedir()}=/home`].filter(Boolean).join(" "),
};

const native = join(root, "native");
const built = spawnSync("cargo", ["build", "--release", "--target", "wasm32-wasip1", "--lib", "--locked", "--workspace"], { cwd: native, env, stdio: "inherit" });
if (built.status !== 0) {
  console.error(`build-native: cargo failed in native/${built.error ? `: ${built.error.message}` : ""}`);
  process.exit(built.status ?? 1);
}
const hash = sourcesHash(root);
for (const { name } of NATIVE_READERS) {
  const module = stamped(readFileSync(join(native, "target", "wasm32-wasip1", "release", `${name.replaceAll("-", "_")}.wasm`)), hash);
  writeFileSync(join(native, `${name}.wasm`), module);
  console.log(`build-native: native/${name}.wasm (${Math.round(module.length / 1024)} KB)`);
}
