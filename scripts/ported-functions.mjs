#!/usr/bin/env node
/**
 * Compares the functions written in Rust with the TypeScript ones they came from.
 *
 * A Rust function that stands for a TypeScript one says so in a comment above it, with a hash of that function's code:
 *
 *   // port: src/core/car-linker.ts#linkCars@3f2a9c1d77e0
 *
 * A constant at the top of a file, a pattern or a table of words, is named the same way. No list asks for one.
 *
 * Listed are
 *   stale  the TypeScript function changed since the comment was written,
 *   gone   there is no such function or constant (or file) any more,
 *   new    a function of a file that has Rust partners, without one of its own.
 *
 * Where a branch is not ported, the Rust code states the line of the TypeScript it would stand for: `outside!(1204)`,
 * `never!(car.bay > 9, "garage", 88)`. `native/stops.txt` holds which place of which function each of these numbers means;
 * how is in scripts/lib/stop-lines.mjs. Listed are
 *   moved     the function is as it was and the line is another one: --fix-lines writes it,
 *   changed   the function is another one now, so the line has to be read again (under its `stale`, where it has one),
 *   unclear   the number has more than one meaning, as after a merge,
 *   unknown   it is on no line of code of any function,
 *   added     it is right as far as one can see and not in stops.txt yet: --fix-lines puts it there.
 *
 *   node scripts/ported-functions.mjs                      the lists and their counts
 *   node scripts/ported-functions.mjs --fix-lines          writes the lines that moved, also where a test or a comment
 *                                                          repeats them, and stops.txt
 *   node scripts/ported-functions.mjs --take-lines <path.ts>#<name>   the same, and takes every stop of a function that
 *                                                          changed as it stands: its lines were read again, after
 *                                                          a run with --fix-lines (repeatable)
 *   node scripts/ported-functions.mjs --file <path.ts>     that file as well, though no comment names it yet (repeatable)
 *   node scripts/ported-functions.mjs --hash <path.ts>[#name]   the comments to write for a file, or for one function or constant
 *   node scripts/ported-functions.mjs --unported           every analysis file of src/ that no comment names
 *   node scripts/ported-functions.mjs --json               the same as JSON
 *   … --rust <dir>                                         where the Rust sources are (default: native)
 *
 * The hash is over the code's tokens: a comment or the layout does not change it. A function inside another is part of
 * it and has no entry. Exits with 1 when something is stale or gone or a stop is in a list, with 2 when it could not look.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BUILT, CLI_ROOT, filesEndingWith, isMain, posixFrom } from "./lib/files.mjs";
import { stopLines, writeStops } from "./lib/stop-lines.mjs";
import { constantsOf, functionsOf } from "./lib/ts-functions.mjs";

const PORT = /^[ \t]*\/\/+!?[ \t]*port:[ \t]*(\S+?)#(\S+)@([0-9a-f]+)[ \t]*$/;
/** A comment line that begins as such a comment does, whatever is wrong with the rest. */
const MEANT = /^[ \t]*(?:\/\/+!?|\/\*+!?|\*)[ \t]*port:/i;
/** What runs no part of an analysis: the entry points, the MCP server, type declarations and what only tests use. */
const NOT_ANALYSIS = [/\.test\.ts$/, /\.d\.ts$/, /^src\/(?:cli|index|test-setup|readme-facts)\.ts$/, /^src\/mcp\//];

/** Every file under a folder with this ending, by its path from `root`. */
function filesUnder(root, dir, ending) {
  const folder = join(root, dir);
  if (!existsSync(folder)) return [];
  return filesEndingWith(folder, ending, BUILT)
    .map((file) => posixFrom(root, file))
    .sort();
}

/** Every `// port:` comment of the Rust sources. */
export function portComments(root, rust = "native") {
  const out = [];
  for (const path of filesUnder(root, rust, ".rs")) {
    readFileSync(join(root, path), "utf8").split("\n").forEach((text, i) => {
      const m = PORT.exec(text.trimEnd());
      if (m) out.push({ rust: `${path}:${i + 1}`, file: m[1], name: m[2], hash: m[3] });
      else if (MEANT.test(text)) out.push({ rust: `${path}:${i + 1}`, unreadable: text.trim() });
    });
  }
  return out;
}

/** Gives the functions of a TypeScript file by name, without those inside another, or null where there is no such file. Each file is read once. */
function functionsReader(root) {
  const outer = async (source) => new Map((await functionsOf(source)).filter((f) => !f.nested).map((f) => [f.name, f]));
  return reader(root, outer);
}

/** The same for its constants. */
const constantsReader = (root) => reader(root, constantsOf);

function reader(root, of) {
  const read = new Map();
  return (file) => {
    const path = resolve(root, file);
    if (!read.has(path)) read.set(path, existsSync(path) ? of(readFileSync(path, "utf8")) : null);
    return read.get(path);
  };
}

/** The three lists. `files` are TypeScript files counted as ported though no comment names them. */
export async function ledger({ root = CLI_ROOT, rust = "native", files = [], functionsAt = functionsReader(root) } = {}) {
  const comments = portComments(root, rust);
  const result = { ported: 0, stale: [], gone: [], new: [], unreadable: comments.filter((c) => c.unreadable) };
  const named = Map.groupBy(comments.filter((c) => !c.unreadable), (c) => c.file);
  for (const file of files) if (!named.has(file)) named.set(file, []);
  const constantsAt = constantsReader(root);
  for (const [file, ported] of [...named].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const functions = await functionsAt(file);
    if (!functions) {
      for (const c of ported) result.gone.push({ ...c, why: "the file is gone" });
      continue;
    }
    for (const c of ported) {
      const f = functions.get(c.name) ?? (await constantsAt(file)).get(c.name);
      if (!f) result.gone.push({ ...c, why: "no function or constant of this name" });
      else if (f.hash !== c.hash) result.stale.push({ ...c, line: f.line, now: f.hash });
      else result.ported++;
    }
    const known = new Set(ported.map((c) => c.name));
    for (const f of functions.values()) if (!known.has(f.name)) result.new.push({ file, name: f.name, line: f.line, hash: f.hash });
  }
  return result;
}

/** The three lists, and in `stops` what `stopLines` says of the lines the Rust code states. `take` has `<file>#<function>`. */
export async function fullLedger({ root = CLI_ROOT, rust = "native", files = [], take = [] } = {}) {
  const functionsAt = functionsReader(root);
  const result = await ledger({ root, rust, files, functionsAt });
  const stale = new Set([...result.stale, ...result.gone].map((c) => `${c.file}#${c.name}`));
  return { ...result, stops: await stopLines({ root, rust, functionsAt, stale, take: new Set(take) }) };
}

/** Prints the lists of `fullLedger`; `fixed` says that the lines were written. */
function print(result, fixed) {
  const { stops } = result;
  const stop = (kind, s) => `${kind}  ${s.rust}${s.line === undefined ? "" : `  ${s.file}:${s.line}`}`;
  const inside = Map.groupBy(stops.changed, (s) => `${s.file}#${s.name}`);
  const withStops = (c) => {
    for (const s of inside.get(`${c.file}#${c.name}`) ?? []) console.log(`  ${stop("changed", s)}`);
    inside.delete(`${c.file}#${c.name}`);
  };
  for (const c of result.unreadable) console.log(`unreadable  ${c.rust}  ${c.unreadable}`);
  for (const c of result.stale) {
    console.log(`stale  ${c.file}:${c.line} ${c.name}  (${c.rust}, now @${c.now})`);
    withStops(c);
  }
  for (const c of result.gone) {
    console.log(`gone   ${c.file} ${c.name}  (${c.rust}): ${c.why}`);
    withStops(c);
  }
  for (const f of result.new) console.log(`new    ${f.file}:${f.line} ${f.name}`);
  for (const s of [...inside.values()].flat()) console.log(`${stop("changed", s)} ${s.name}`);
  for (const s of stops.moved) console.log(`${stop("moved", s)} -> ${s.now} ${s.name}`);
  for (const kind of ["unclear", "unknown"]) for (const s of stops[kind]) console.log(`${stop(kind, s)}: ${s.why}`);
  for (const s of stops.added) console.log(`${stop("added", s)} ${s.name}`);
  console.log(`${result.ported} up to date, ${result.stale.length} stale, ${result.gone.length} gone, ${result.new.length} new`);
  const counts = ["moved", "changed", "unclear", "unknown", "added"].map((kind) => `${stops[kind].length} ${kind}`).join(", ");
  console.log(`${stops.count} stops: ${counts}`);
  if (fixed) console.log(`written: ${stops.writes.size} files, ${stops.echoes} numbers of tests and comments among it`);
  else if (stops.writes.size > 0) console.log("--fix-lines writes the lines that moved and stops.txt");
}

/** Every analysis file of `src/` that no `// port:` comment names, with how many functions it has. */
export async function unported({ root = CLI_ROOT, rust = "native" } = {}) {
  const named = new Set(portComments(root, rust).map((c) => c.file));
  const out = [];
  for (const file of filesUnder(root, "src", ".ts")) {
    if (named.has(file) || NOT_ANALYSIS.some((re) => re.test(file))) continue;
    const functions = (await functionsOf(readFileSync(join(root, file), "utf8"))).filter((f) => !f.nested).length;
    if (functions === 0 && file.startsWith("src/types/")) continue;
    // A file of types and constants has nothing to port as a function, and still has to go somewhere: it is listed.
    out.push({ file, functions });
  }
  return out;
}

async function main(argv) {
  const values = (name) => argv.flatMap((a, i) => (a === `--${name}` ? [argv[i + 1]] : []));
  const known = new Set(["--file", "--hash", "--unported", "--json", "--rust", "--fix-lines", "--take-lines"]);
  const odd = argv.find((a, i) => (a.startsWith("--") ? !known.has(a) : !["--file", "--hash", "--rust", "--take-lines"].includes(argv[i - 1])));
  if (odd) throw new Error(`unknown argument ${odd}`);
  const [rust = "native"] = values("rust");
  const files = values("file");
  for (const path of [...values("rust"), ...files]) if (!path || !existsSync(resolve(CLI_ROOT, path))) throw new Error(`no such file or folder: ${path}`);
  const json = argv.includes("--json");
  const [asked] = values("hash");
  if (argv.includes("--hash") && !asked) throw new Error("--hash needs a file");
  if (asked) {
    // A private method has a # of its own.
    const [, file, name] = /^([^#]*)(?:#(.*))?$/.exec(asked);
    const source = readFileSync(resolve(CLI_ROOT, file), "utf8");
    const functions = (await functionsOf(source)).filter((f) => !f.nested && (!name || f.name === name));
    if (name && functions.length === 0) functions.push(...[(await constantsOf(source)).get(name)].filter(Boolean));
    if (functions.length === 0) throw new Error(`${file} has ${name ? `no function or constant ${name}` : "no function at all"}`);
    for (const f of functions) console.log(`// port: ${file}#${f.name}@${f.hash}`);
    return 0;
  }
  if (argv.includes("--unported")) {
    const list = await unported({ rust });
    if (json) console.log(JSON.stringify(list, null, 1));
    else {
      for (const { file, functions } of list) console.log(`${file}  ${functions}`);
      console.log(`${list.length} analysis files without a Rust partner, ${list.reduce((n, f) => n + f.functions, 0)} functions`);
      console.log("not looked at: the entry points, src/mcp, the files of src/types without a function, and tests");
    }
    return 0;
  }
  const take = values("take-lines");
  const functionsAt = functionsReader(CLI_ROOT);
  for (const name of take) {
    const [, file, own] = /^([^#]+)#(.+)$/.exec(name ?? "") ?? [];
    if (!file) throw new Error("--take-lines needs <path.ts>#<name>");
    if (!(await functionsAt(file))?.has(own)) throw new Error(`${file} has no function ${own}`);
  }
  const result = await fullLedger({ rust, files, take });
  const { writes, ...stops } = result.stops;
  const fix = argv.includes("--fix-lines") || take.length > 0;
  if (fix) writeStops(result.stops);
  if (json) console.log(JSON.stringify({ ...result, stops }, null, 1));
  else print(result, fix);
  const open = stops.changed.length + stops.unclear.length + stops.unknown.length + (fix ? 0 : writes.size);
  return result.stale.length + result.gone.length + result.unreadable.length + open > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 2;
    },
  );
}
