// Builds native/linker.wasm, the linker in Rust, which `CLARIFYDOC_ENGINE=rust` and `both` link with. It is not
// committed and not published: TypeScript links by default, and whoever wants the other one builds it here. A CLI build
// copies it to dist/native/ where it is there (copy-grammars.mjs).
//
// Needs rustup's cargo (native/rust-toolchain.toml pins the compiler and its wasm32-wasip1 target), and no C compiler.
// The module carries the hash of its sources (`sourcesHash`), as the readers do: linker-module.test.ts fails on an old one.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cargoPath, LINKER, sourcesHash, stamped, TARGET, unhashedSources } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const native = join(root, "native");
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const target = process.env.CARGO_TARGET_DIR ?? join(native, "target");
// The message of a panic names source files: spelled from fixed roots, the module holds no local path.
const RUSTFLAGS = [process.env.RUSTFLAGS, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/cli`, `--remap-path-prefix=${homedir()}=/home`].filter(Boolean).join(" ");

const fail = (why, status = 1) => {
  console.error(`build-linker: ${why}`);
  process.exit(status);
};

const args = ["build", "--release", "--target", TARGET, "--lib", "--locked", "-p", LINKER];
const built = spawnSync("cargo", args, { cwd: native, env: { ...process.env, PATH: cargoPath(), CARGO_TARGET_DIR: target, RUSTFLAGS }, stdio: "inherit" });
if (built.status !== 0) fail(`cargo failed${built.error ? `: ${built.error.message}` : ""}`, built.status ?? 1);

const release = join(target, TARGET, "release");
const unhashed = unhashedSources(root, LINKER, readFileSync(join(release, `${LINKER}.d`), "utf8"));
if (unhashed.length > 0) fail(`the module is built from ${unhashed.join(", ")}, which its hash leaves out (crateFiles in native-readers.mjs)`);
const module = stamped(readFileSync(join(release, `${LINKER}.wasm`)), sourcesHash(root, LINKER));
writeFileSync(join(native, `${LINKER}.wasm`), module);
console.log(`build-linker: native/${LINKER}.wasm (${Math.round(module.length / 1024)} KB)`);
