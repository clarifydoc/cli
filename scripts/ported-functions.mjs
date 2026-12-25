#!/usr/bin/env node
/**
 * Compares the functions written in Rust with the TypeScript ones they came from.
 *
 * A Rust function that stands for a TypeScript one says so in a comment above it, with a hash of that function's code:
 *
 *   // port: src/core/car-linker.ts#linkCars@3f2a9c1d77e0
 *
 * Listed are
 *   stale  the TypeScript function changed since the comment was written,
 *   gone   there is no such function (or file) any more,
 *   new    a function of a file that has Rust partners, without one of its own.
 *
 *   node scripts/ported-functions.mjs                      the three lists and their counts
 *   node scripts/ported-functions.mjs --file <path.ts>     that file as well, though no comment names it yet (repeatable)
 *   node scripts/ported-functions.mjs --hash <path.ts>[#name]   the comments to write for a file, or for one function
 *   node scripts/ported-functions.mjs --unported           every analysis file of src/ that no comment names
 *   node scripts/ported-functions.mjs --json               the same as JSON
 *   … --rust <dir>                                         where the Rust sources are (default: native)
 *
 * The hash is over the code's tokens: a comment or the layout does not change it. A function inside another is part of
 * it and has no entry. Exits with 1 when something is stale or gone, with 2 when it could not look.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { CLI_ROOT } from "./lib/type-shapes.mjs";
import { functionsOf } from "./lib/ts-functions.mjs";

const PORT = /^[ \t]*\/\/+!?[ \t]*port:[ \t]*(\S+?)#(\S+)@([0-9a-f]+)[ \t]*$/;
/** A comment line that begins as such a comment does, whatever is wrong with the rest. */
const MEANT = /^[ \t]*(?:\/\/+!?|\/\*+!?|\*)[ \t]*port:/i;
/** What runs no part of an analysis: the entry points, the MCP server, type declarations and what only tests use. */
const NOT_ANALYSIS = [/\.test\.ts$/, /\.d\.ts$/, /^src\/(?:cli|index|test-setup|readme-facts)\.ts$/, /^src\/mcp\//];

const posix = (path) => path.split(sep).join("/");
/** Every file under a folder with this ending, by its path from `root`. */
function filesUnder(root, dir, ending) {
  const folder = join(root, dir);
  if (!existsSync(folder)) return [];
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(ending))
    .map((e) => posix(relative(root, join(e.parentPath, e.name))))
    .filter((path) => !/(?:^|\/)(?:target|node_modules)\//.test(path))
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

/** The three lists. `files` are TypeScript files counted as ported though no comment names them. */
export async function ledger({ root = CLI_ROOT, rust = "native", files = [] } = {}) {
  const comments = portComments(root, rust);
  const result = { ported: 0, stale: [], gone: [], new: [], unreadable: comments.filter((c) => c.unreadable) };
  const named = Map.groupBy(comments.filter((c) => !c.unreadable), (c) => c.file);
  for (const file of files) if (!named.has(file)) named.set(file, []);
  for (const [file, ported] of [...named].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const path = resolve(root, file);
    if (!existsSync(path)) {
      for (const c of ported) result.gone.push({ ...c, why: "the file is gone" });
      continue;
    }
    const functions = new Map((await functionsOf(readFileSync(path, "utf8"))).filter((f) => !f.nested).map((f) => [f.name, f]));
    for (const c of ported) {
      const f = functions.get(c.name);
      if (!f) result.gone.push({ ...c, why: "no function of this name" });
      else if (f.hash !== c.hash) result.stale.push({ ...c, line: f.line, now: f.hash });
      else result.ported++;
    }
    const known = new Set(ported.map((c) => c.name));
    for (const f of functions.values()) if (!known.has(f.name)) result.new.push({ file, name: f.name, line: f.line, hash: f.hash });
  }
  return result;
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
  const known = new Set(["--file", "--hash", "--unported", "--json", "--rust"]);
  const odd = argv.find((a, i) => (a.startsWith("--") ? !known.has(a) : !["--file", "--hash", "--rust"].includes(argv[i - 1])));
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
    const functions = (await functionsOf(readFileSync(resolve(CLI_ROOT, file), "utf8"))).filter((f) => !f.nested && (!name || f.name === name));
    if (functions.length === 0) throw new Error(`${file} has no function ${name ?? "at all"}`);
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
  const result = await ledger({ rust, files });
  if (json) console.log(JSON.stringify(result, null, 1));
  else {
    for (const c of result.unreadable) console.log(`unreadable  ${c.rust}  ${c.unreadable}`);
    for (const c of result.stale) console.log(`stale  ${c.file}:${c.line} ${c.name}  (${c.rust}, now @${c.now})`);
    for (const c of result.gone) console.log(`gone   ${c.file} ${c.name}  (${c.rust}): ${c.why}`);
    for (const f of result.new) console.log(`new    ${f.file}:${f.line} ${f.name}`);
    console.log(`${result.ported} up to date, ${result.stale.length} stale, ${result.gone.length} gone, ${result.new.length} new`);
  }
  return result.stale.length + result.gone.length + result.unreadable.length > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 2;
    },
  );
}
