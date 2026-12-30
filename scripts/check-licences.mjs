#!/usr/bin/env node
/**
 * Compares the licence texts in native/licences/ with the crates that the crates of native/ link, as Cargo resolves
 * them for a WebAssembly module. The texts go into the package beside the modules (scripts/copy-grammars.mjs), so a
 * crate that comes in brings its own, and so does the npm package a crate compiles C sources of. What only a test, a build script or a macro needs is not linked and has none.
 *
 *   node scripts/check-licences.mjs            fails on a text that is missing, differs or belongs to no linked crate
 *   node scripts/check-licences.mjs --write    writes them from the sources Cargo downloaded
 *
 * A text is `<crate>.<file>`, `/` in the file's path written as `__`; two versions of one crate are `<crate>-<version>`.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CLI_ROOT, filesEndingWith, isMain, posixFrom } from "./lib/files.mjs";
import { TARGET, cargoPath } from "./native-readers.mjs";

/** The crates that come without the text of their licence, and the npm package of the same authors that has it. */
const ELSEWHERE = { "tree-sitter": "web-tree-sitter", "tree-sitter-rust": "tree-sitter-rust" };

const LICENCE = /(?:^|\/)(?:LICEN[CS]E|COPYING|UNLICENSE|NOTICE|COPYRIGHT)[^/]*(?<!\.rs)$/i;

/** The packages that the workspace's crates link and that are none of them, by `cargo metadata`. */
function linkedPackages({ packages, resolve: { nodes }, workspace_members }) {
  const packageOf = new Map(packages.map((p) => [p.id, p]));
  const depsOf = new Map(nodes.map((n) => [n.id, n.deps]));
  const isMacro = (id) => packageOf.get(id).targets.some((t) => t.kind.includes("proc-macro"));
  // A crate of the workspace that only build scripts need is in no module, and nor is what it links.
  const needs = (kind) => new Set(nodes.flatMap((n) => n.deps.filter((d) => d.dep_kinds.some((k) => k.kind === kind)).map((d) => d.pkg)));
  const [built, used] = [needs("build"), needs(null)];
  const linked = new Set(workspace_members.filter((id) => !built.has(id) || used.has(id)));
  for (const id of linked) for (const d of depsOf.get(id)) if (d.dep_kinds.some((k) => k.kind === null) && !isMacro(d.pkg)) linked.add(d.pkg);
  return [...linked].filter((id) => !workspace_members.includes(id)).map((id) => packageOf.get(id));
}

/** The npm packages whose C sources a crate of the workspace compiles (`c-sources` in its manifest), as npm has them or as our copy in grammars/. */
function compiledPackages({ packages }) {
  const folders = packages.flatMap((p) => (p.metadata?.["c-sources"] ?? []).map((folder) => posixFrom(dirname(p.manifest_path), resolve(dirname(p.manifest_path), folder))));
  return [...new Set(folders.map((folder) => /(?:^|\/)(?:node_modules|grammars)\/((?:@[^/]+\/)?[^/]+)/.exec(folder)?.[1]).filter(Boolean))];
}

/** The texts the linked crates need: `{ name, crate, from }`, `from` null where no file is known to hold it. */
function licenceTexts(metadata, modules) {
  const linked = linkedPackages(metadata);
  const compiled = compiledPackages(metadata).map((crate) => ({ crate, name: `${crate.replaceAll("/", "__")}.LICENSE`, from: join(modules, crate, "LICENSE") }));
  const crates = linked.flatMap(({ name, version, manifest_path }) => {
    const crate = linked.filter((p) => p.name === name).length > 1 ? `${name}-${version}` : name;
    const folder = dirname(manifest_path);
    const files = filesEndingWith(folder, "").map((file) => posixFrom(folder, file)).filter((file) => LICENCE.test(file)).sort();
    const own = files.map((file) => ({ crate, name: `${crate}.${file.replaceAll("/", "__")}`, from: join(folder, file) }));
    if (files.some((file) => !file.includes("/"))) return own;
    return [...own, { crate, name: `${crate}.LICENSE`, from: ELSEWHERE[name] ? join(modules, ELSEWHERE[name], "LICENSE") : null }];
  });
  return [...crates, ...compiled];
}

const textOf = (file) => readFileSync(file, "utf8").replaceAll("\r\n", "\n");

/** What is wrong with the texts in `folder`. `modules` is the node_modules folder, which need not be there to check. */
export function licenceProblems(metadata, folder, modules) {
  const texts = licenceTexts(metadata, modules);
  const problems = texts.flatMap(({ crate, name, from }) => {
    if (from === null) return [`${crate} is linked and ships no licence text: say in ELSEWHERE of scripts/check-licences.mjs which npm package has it`];
    if (!existsSync(join(folder, name))) return [`${name} is missing, and ${crate} is linked`];
    return existsSync(from) && textOf(from) !== textOf(join(folder, name)) ? [`${name} is not the text that ${crate} ships`] : [];
  });
  const needed = new Set(texts.map((t) => t.name));
  return [...problems, ...readdirSync(folder).filter((name) => !needed.has(name)).map((name) => `${name} belongs to no linked crate`)];
}

/** Writes the texts into `folder` and removes the others. */
export function writeLicences(metadata, folder, modules) {
  const texts = licenceTexts(metadata, modules).filter(({ from }) => from !== null);
  for (const { name, from } of texts) writeFileSync(join(folder, name), textOf(from));
  for (const name of readdirSync(folder)) if (!texts.some((t) => t.name === name)) rmSync(join(folder, name));
}

if (isMain(import.meta.url)) {
  const args = ["metadata", "--format-version", "1", "--locked", "--filter-platform", TARGET];
  const run = spawnSync("cargo", args, { cwd: join(CLI_ROOT, "native"), env: { ...process.env, PATH: cargoPath() }, encoding: "utf8", maxBuffer: 1 << 28 });
  if (run.status !== 0) {
    console.error(`cargo ${args.join(" ")}\n${run.error?.message ?? run.stderr}`);
    process.exit(2);
  }
  const given = [JSON.parse(run.stdout), join(CLI_ROOT, "native", "licences"), join(CLI_ROOT, "node_modules")];
  if (process.argv.includes("--write")) writeLicences(...given);
  const problems = licenceProblems(...given);
  for (const problem of problems) console.error(`native/licences: ${problem}`);
  if (problems.length > 0) {
    console.error(`\nlicences: ${problems.length} problem(s); \`node scripts/check-licences.mjs --write\` takes the texts from the crates`);
    process.exit(1);
  }
  console.log(`licences: a text for each of the ${linkedPackages(given[0]).length} linked crates and ${compiledPackages(given[0]).length} compiled npm package(s)`);
}
