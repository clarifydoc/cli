import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { cargoPath, crateName, sourcesHash, stamped, TARGET, unhashedSources } from "../native-readers.mjs";
import { LARGEST_BODY_BYTES, largestBody } from "./largest-function.mjs";

/** Where cargo keeps the sources of the packages. */
export const cargoHome = () => process.env.CARGO_HOME ?? join(homedir(), ".cargo");

/**
 * Builds the module `name` of `root`/native and writes `native/<name>.wasm`, stamped with the hash of its sources. `env`
 * is what cargo gets besides: the C compiler of a module with C in it. A throw says why there is no module. One build per
 * module: crates that are built together share the features any of them asks of a dependency, so another crate of the
 * workspace could change this module's bytes.
 */
export function buildModule(root, name, env = {}) {
  const native = join(root, "native");
  const crate = crateName(name);
  const target = resolve(native, process.env.CARGO_TARGET_DIR ?? "target");
  // The message of a panic names source files: spelled from fixed roots, a module holds no local path and is the same
  // bytes on every machine.
  const roots = [[cargoHome(), "/cargo"], [root, "/cli"], [homedir(), "/home"]].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  const RUSTFLAGS = [process.env.RUSTFLAGS, ...roots].filter(Boolean).join(" ");
  const args = ["build", "--release", "--target", TARGET, "--lib", "--locked", "-p", crate];
  const built = spawnSync("cargo", args, { cwd: native, env: { ...process.env, ...env, PATH: cargoPath(), CARGO_TARGET_DIR: target, RUSTFLAGS }, stdio: "inherit" });
  if (built.status !== 0) throw new Error(`cargo failed on ${crate}${built.error ? `: ${built.error.message}` : ""}`);
  const release = join(target, TARGET, "release");
  const unhashed = unhashedSources(root, name, readFileSync(join(release, `${crate}.d`), "utf8"), target);
  if (unhashed.length > 0)
    throw new Error(`${name} is built from ${unhashed.join(", ")}, which its hash leaves out: move it into the crate, and name it like no test or document (crateFiles in native-readers.mjs)`);
  const wasm = readFileSync(join(release, `${crate}.wasm`));
  const largest = largestBody(wasm);
  if (largest > LARGEST_BODY_BYTES)
    throw new Error(`a function of ${name} has ${largest} bytes, and V8's optimizing compiler takes hundreds of megabytes for one over ${LARGEST_BODY_BYTES}: split it, as native/grammar-build does with a grammar's lexer`);
  const module = stamped(wasm, sourcesHash(root, name));
  writeFileSync(join(native, `${name}.wasm`), module);
  console.log(`built native/${name}.wasm (${Math.round(module.length / 1024)} KB)`);
}

/** Runs a build script: what stops it is said with its name, and it ends with 1. */
export function building(script, build) {
  try {
    build();
  } catch (err) {
    console.error(`${script}: ${err.message}`);
    process.exit(1);
  }
}
