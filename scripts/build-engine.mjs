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
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cargoPath, crateName, ENGINE_MODULES, sourcesHash, stamped, TARGET, unhashedSources } from "./native-readers.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const native = join(root, "native");
const cargoHome = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const target = process.env.CARGO_TARGET_DIR ?? join(native, "target");
// The message of a panic names source files: spelled from fixed roots, a module holds no local path.
const RUSTFLAGS = [process.env.RUSTFLAGS, `--remap-path-prefix=${cargoHome}=/cargo`, `--remap-path-prefix=${root}=/cli`, `--remap-path-prefix=${homedir()}=/home`].filter(Boolean).join(" ");

const fail = (why, status = 1) => {
  console.error(`build-engine: ${why}`);
  process.exit(status);
};

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !ENGINE_MODULES.includes(name));
if (unknown.length > 0) fail(`no module ${unknown.join(", ")}: ${ENGINE_MODULES.join(", ")}`);

const release = join(target, TARGET, "release");
for (const name of asked.length > 0 ? asked : ENGINE_MODULES) {
  const crate = crateName(name);
  const args = ["build", "--release", "--target", TARGET, "--lib", "--locked", "-p", crate];
  const built = spawnSync("cargo", args, { cwd: native, env: { ...process.env, PATH: cargoPath(), CARGO_TARGET_DIR: target, RUSTFLAGS }, stdio: "inherit" });
  if (built.status !== 0) fail(`cargo failed${built.error ? `: ${built.error.message}` : ""}`, built.status ?? 1);
  const unhashed = unhashedSources(root, name, readFileSync(join(release, `${crate}.d`), "utf8"));
  if (unhashed.length > 0) fail(`the module is built from ${unhashed.join(", ")}, which its hash leaves out (crateFiles in native-readers.mjs)`);
  const module = stamped(readFileSync(join(release, `${crate}.wasm`)), sourcesHash(root, name));
  writeFileSync(join(native, `${name}.wasm`), module);
  console.log(`build-engine: native/${name}.wasm (${Math.round(module.length / 1024)} KB)`);
}
