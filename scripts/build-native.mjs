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
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cargoPath, crateName, NATIVE_READERS, sourcesHash, stamped, unhashedSources } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WASI_SDK = "34.0";
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");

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
const env = {
  ...process.env,
  PATH: cargoPath(),
  CC_wasm32_wasip1: join(sdk, "bin", "clang"),
  AR_wasm32_wasip1: join(sdk, "bin", "llvm-ar"),
  CFLAGS_wasm32_wasip1: `--sysroot=${join(sdk, "share", "wasi-sysroot")} -O3 -ffile-prefix-map=${cargoHome}=/cargo -ffile-prefix-map=${root}=/cli`,
  // Panic and assert messages name source files: spelled from fixed roots, the module holds no local path and is the
  // same bytes on every machine.
  RUSTFLAGS: [process.env.RUSTFLAGS, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/cli`, `--remap-path-prefix=${homedir()}=/home`].filter(Boolean).join(" "),
};

const native = join(root, "native");
const release = join(native, "target", "wasm32-wasip1", "release");
for (const { name } of NATIVE_READERS) {
  const crate = crateName(name);
  // One build per module: crates built together share the features any of them asks of a dependency, so another crate
  // of the workspace could change this module's bytes.
  const built = spawnSync("cargo", ["build", "--release", "--target", "wasm32-wasip1", "--lib", "--locked", "-p", crate], { cwd: native, env, stdio: "inherit" });
  if (built.status !== 0) {
    console.error(`build-native: cargo failed on ${crate}${built.error ? `: ${built.error.message}` : ""}`);
    process.exit(built.status ?? 1);
  }
  const unhashed = unhashedSources(root, name, readFileSync(join(release, `${crate}.d`), "utf8"));
  if (unhashed.length > 0) {
    console.error(`build-native: ${name} is built from ${unhashed.join(", ")}, which its hash leaves out — move it into the crate, and name it like no test or document (crateFiles in scripts/native-readers.mjs).`);
    process.exit(1);
  }
  const module = stamped(readFileSync(join(release, `${crate}.wasm`)), sourcesHash(root, name));
  writeFileSync(join(native, `${name}.wasm`), module);
  console.log(`build-native: native/${name}.wasm (${Math.round(module.length / 1024)} KB)`);
}
