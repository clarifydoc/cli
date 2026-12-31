import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { posixFrom } from "./lib/files.mjs";

// The WebAssembly readers of native/: crate `native/<name>/` (`crateName`) → module `native/<name>.wasm`. `reads` is
// the ending of the files it reads. The licences of what a module links are in native/licences/ (scripts/check-licences.mjs).
export const NATIVE_READERS = [
  { name: "go-reader", reads: ".go" },
  { name: "rust-reader", reads: ".rs" },
];

/** The modules of the engine in Rust, which scripts/build-engine.mjs builds: not committed, so they may be missing. */
export const ENGINE_MODULES = ["linker", "file-reader", "file-bash", "file-go", "file-rust", "file-javascript"];

/** A module of the engine with a language that only tests know. It is built where it is asked for by name. */
export const TRIAL_MODULES = ["file-reader-trial"];

/** The target the modules are compiled for. */
export const TARGET = "wasm32-wasip1";

/** PATH with cargo on it: rustup installs it in ~/.cargo/bin, which a shell profile adds and a spawned node may not have. */
export const cargoPath = () => [join(process.env.CARGO_HOME ?? join(homedir(), ".cargo"), "bin"), process.env.PATH].filter(Boolean).join(delimiter);

/** The folder cargo builds the workspace `native` in. */
const targetFolder = (native) => resolve(native, process.env.CARGO_TARGET_DIR ?? "target");

/** Builds an example of a package of the workspace in `cli`/native and gives the path of the program. */
export function buildExample(cli, packageName, example) {
  const native = join(cli, "native");
  const env = { ...process.env, PATH: cargoPath() };
  const built = spawnSync("cargo", ["build", "--release", "--quiet", "-p", packageName, "--example", example], { cwd: native, env, stdio: "inherit" });
  if (built.status !== 0) throw new Error(`the example ${example} of ${packageName} was not built`);
  return join(targetFolder(native), "release", "examples", example);
}

/** The Cargo package of module `name`. */
export const crateName = (name) => name.replaceAll("-", "_");

/** The custom section of a module that holds the hash of the sources it was built from. */
const SECTION = "sources";

/** The dotted name of a TOML table or key as its parts, unquoted. */
const tomlPath = (name) => [...name.matchAll(/"([^"]*)"|'([^']*)'|([^\s."']+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

/** A TOML text without its comments, each string of several lines written as one. */
const plainToml = (text) =>
  text.replace(/#.*|("""|''')[\s\S]*?\1|"(?:[^"\\\n]|\\.)*"|'[^'\n]*'/g, (part, several) => (part.startsWith("#") ? "" : several ? JSON.stringify(part) : part));

/** A TOML file's values, each with the full path of its key (`["profile", "release", "lto"]`) and as it is written. */
export function tomlValues(text) {
  const values = [];
  let table = [];
  let open = null;
  for (const raw of plainToml(text).split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (open === null && line.startsWith("[")) {
      table = tomlPath(line.replace(/[[\]]/g, " "));
      continue;
    }
    if (open === null) {
      const equals = line.indexOf("=");
      open = { path: [...table, ...tomlPath(line.slice(0, equals))], written: line.slice(equals + 1).trim(), depth: 0 };
      values.push(open);
    } else open.written += ` ${line}`;
    // An array or an inline table goes on until its brackets close.
    for (const [c] of line.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").matchAll(/[[\]{}]/g)) open.depth += c === "[" || c === "{" ? 1 : -1;
    if (open.depth <= 0) open = null;
  }
  return values;
}

/** The packages of a `Cargo.lock`, each with the packages it depends on. A local crate has no `source`. */
function lockedPackages(text) {
  const packages = text.split(/^\[\[package\]\]$/m).slice(1).map((block) => {
    const own = block.split(/^\[/m)[0];
    const value = (key) => new RegExp(`^${key} = "(.*)"$`, "m").exec(own)?.[1] ?? "";
    const names = /^dependencies = \[([^\]]*)\]/m.exec(own)?.[1] ?? "";
    const named = [...names.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    return { name: value("name"), version: value("version"), source: value("source"), checksum: value("checksum"), named, dependsOn: [] };
  });
  // `memchr`, or `memchr 2.8.3` and `memchr 2.8.3 (registry+…)` where the name alone is another package's too; the
  // source of a git package is written there without its commit.
  for (const p of packages) {
    p.dependsOn = p.named.flatMap((dependency) => {
      const [name, version, source] = dependency.split(" ");
      const found = packages.filter((q) => q.name === name && (!version || q.version === version) && (!source || `(${q.source.split("#")[0]})` === source));
      if (found.length === 0) throw new Error(`native/Cargo.lock lists no package ${dependency}, which ${p.name} depends on`);
      return found;
    });
  }
  return packages;
}

/** Folders of a crate that hold nothing it is built from. */
const NOT_BUILT = /^(?:target|tests|benches|examples)$/;

/** Every file of `folder` a crate can be built from: no build output, no document, no test (`tests.rs`, `tests/`). */
function crateFiles(folder) {
  return readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".")) return [];
    if (e.isDirectory()) return NOT_BUILT.test(e.name) ? [] : crateFiles(join(folder, e.name));
    return e.name === "tests.rs" || e.name.endsWith(".md") ? [] : [join(folder, e.name)];
  });
}

/** The folders under `folder` that hold a crate, by the crate's name. */
function crateFolders(folder, found = new Map()) {
  for (const e of readdirSync(folder, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!NOT_BUILT.test(e.name) && !e.name.startsWith(".")) crateFolders(join(folder, e.name), found);
    } else if (e.name === "Cargo.toml") {
      const name = tomlValues(textOf(join(folder, e.name))).find((v) => v.path.join(".") === "package.name");
      if (name) found.set(name.written.slice(1, -1), folder);
    }
  }
  return found;
}

/** A file's bytes as text, with the line ends of a Unix checkout. */
const textOf = (file) => readFileSync(file, "latin1").replaceAll("\r\n", "\n");

/** The folders a crate's manifest names under `package.metadata.<key>`: what it is built from beside its own files. */
function namedFolders(crate, key) {
  const named = tomlValues(textOf(join(crate, "Cargo.toml"))).find((v) => v.path.join(".") === `package.metadata.${key}`);
  return [...(named?.written ?? "").matchAll(/"([^"]*)"/g)].map((m) => join(crate, m[1]));
}

/**
 * Whether one of these packages compiles C sources: a crate that names some (`c-sources`), or the package `tree-sitter`,
 * whose build script compiles its own.
 */
const compileC = ({ linked, folders }) => [...linked].some((p) => p.source !== "" && p.name === "tree-sitter") || folders.some((folder) => namedFolders(folder, "c-sources").length > 0);

/** Whether a package of module `name` compiles C sources, so its build takes a C compiler (lib/wasi-sdk.mjs). */
export const holdsC = (root, name) => compileC(cratesOf(root, name));

/** Every local file the crates in `folders` are built from: their own, the C sources they name and what they take in of another crate (`sources`). */
const builtFrom = (folders) => [...new Set([...folders, ...folders.flatMap((folder) => [...namedFolders(folder, "c-sources"), ...namedFolders(folder, "sources")])].flatMap(crateFiles))];

/** The packages module `name` links, from `Cargo.lock`, and the folders of the local ones. */
function cratesOf(root, name) {
  const packages = lockedPackages(textOf(join(root, "native", "Cargo.lock")));
  const own = packages.find((p) => p.source === "" && p.name === crateName(name));
  if (!own) throw new Error(`native/Cargo.lock names no crate ${crateName(name)}`);
  const linked = new Set([own]);
  for (const p of linked) for (const d of p.dependsOn) linked.add(d);
  const folderOf = crateFolders(join(root, "native"));
  const folders = [...linked].filter((p) => p.source === "").map((p) => {
    const folder = folderOf.get(p.name);
    if (!folder) throw new Error(`native/ holds no crate ${p.name}, which Cargo.lock names`);
    return folder;
  });
  return { linked, folders };
}

/** Whether a value of the workspace manifest can change a module that links `linked`; `words` is what its crates' manifests hold. */
function reaches([table, key, ...rest], linked, words) {
  if (table === "workspace") {
    if (key === "dependencies" && rest.length > 0) return words.has(rest[0]);
    return !["members", "default-members", "exclude", "lints", "metadata"].includes(key);
  }
  if (table !== "profile" || key === undefined) return true;
  if (key !== "release" || rest[0] !== "package") return key === "release";
  // `[profile.release.package.<spec>]`: a crate's name, alone or with its version. Any other spec (`*`, a URL) may be a linked one's.
  const crate = /^([\w-]+)(?:[@:]\d.*)?$/.exec(rest[1] ?? "")?.[1];
  return crate === undefined || [...linked].some((p) => p.name === crate);
}

/**
 * The hash of what module `name` is built from: the files of its crate and of the local crates it depends on, the
 * C sources and the sources of another crate those name, the packages `Cargo.lock` gives them, and what of the shared build files reaches them (the workspace manifest, the
 * compiler pin, the scripts that build it). A crate the module does not link, and what the shared files say of it, is left out,
 * so adding or changing one leaves the module current. What this cannot tell apart counts as an input: an optional
 * dependency of a linked package is in `Cargo.lock` as soon as any crate of the workspace turns it on.
 */
export function sourcesHash(root, name) {
  const native = join(root, "native");
  const { linked, folders } = cratesOf(root, name);
  // What cargo and rustup read too where it is there, by its old name as well.
  const settings = [join(native, "rust-toolchain"), ...[root, native].flatMap((folder) => ["config", "config.toml"].map((file) => join(folder, ".cargo", file)))];
  const ofEngine = [...ENGINE_MODULES, ...TRIAL_MODULES].includes(name);
  const withC = !ofEngine || compileC({ linked, folders });
  const scripts = [ofEngine ? "build-engine.mjs" : "build-native.mjs", "lib/build-module.mjs", "lib/largest-function.mjs", ...(withC ? ["lib/wasi-sdk.mjs"] : [])].map((file) => join(root, "scripts", file));
  const files = [...builtFrom(folders), ...scripts, ...settings.filter((file) => existsSync(file))];
  const inputs = files.map((file) => [posixFrom(root, file), textOf(file)]);
  for (const p of linked) inputs.push([`package ${p.name} ${p.version}`, `${p.source} ${p.checksum} ${p.dependsOn.map((d) => `${d.name} ${d.version}`).sort().join(", ")}`]);
  const shared = (file, counts) => {
    for (const v of tomlValues(textOf(join(native, file)))) if (counts(v.path)) inputs.push([`${file} ${v.path.join(".")}`, v.written]);
  };
  const words = new Set(folders.flatMap((folder) => plainToml(textOf(join(folder, "Cargo.toml"))).match(/[\w-]+/g) ?? []));
  shared("Cargo.toml", (path) => reaches(path, linked, words));
  shared("rust-toolchain.toml", (path) => path[1] === "channel");
  const hash = createHash("sha256");
  for (const input of inputs.map((i) => `${i.join("\0")}\0`).sort()) hash.update(input, "latin1");
  return hash.digest("hex");
}

/** The files under `path`, itself where it is no folder. */
const filesUnder = (path) =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(path).flatMap((name) => filesUnder(join(path, name))) : [path];

/**
 * The local files the compiler or a build script read for module `name` (its `<crate>.d` file, as Cargo writes it) that
 * `sourcesHash` leaves out: data a crate includes from elsewhere, or a file named like a test. The build refuses them.
 * What the build itself wrote is none of them. It lies in two folders of `target`, which can be the checkout itself.
 */
export function unhashedSources(root, name, depInfo, target = join(root, "native", "target")) {
  const hashed = new Set(builtFrom(cratesOf(root, name).folders).map((file) => posixFrom(root, file)));
  const read = depInfo.slice(depInfo.indexOf(": ") + 2).split("\n")[0].split(/(?<!\\) /).filter(Boolean);
  const built = [join(target, TARGET), join(target, "release", "build")];
  const files = read.flatMap((path) => filesUnder(path.replaceAll("\\ ", " "))).filter((file) => built.every((folder) => posixFrom(folder, file).startsWith("../")));
  return files.map((file) => posixFrom(root, file)).filter((file) => !hashed.has(file));
}

/** A module's bytes with `hash` in its custom section. */
export function stamped(bytes, hash) {
  const text = (s) => [s.length, ...Buffer.from(s, "latin1")];
  const content = [...text(SECTION), ...Buffer.from(hash, "latin1")];
  // One byte holds the length of a section shorter than 128: the name and a SHA-256 in hex are 72.
  return Buffer.concat([bytes, Buffer.from([0, content.length, ...content])]);
}

/** The hash a module was stamped with, or null. */
export function stampOf(module) {
  const [section] = WebAssembly.Module.customSections(module, SECTION);
  return section ? Buffer.from(section).toString("latin1") : null;
}
