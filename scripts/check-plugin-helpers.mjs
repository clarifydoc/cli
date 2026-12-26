#!/usr/bin/env node
// Fails when the same helper body is declared in two plugin folders (a shared helper belongs in
// src/extractors/shared or src/extractors/plugins/shared, where each plugin imports it).
// A declaration is a top-level `function` of at least MIN_BODY normalized characters; bodies are compared
// with comments and whitespace removed and the declared name ignored. The reading is approximate on purpose
// (a function ends at the next `}` in column 0; a `//` inside a literal reads as a comment): it catches copies,
// it does not prove two helpers different. A body left on purpose goes in
// scripts/plugin-helpers-allow.json as { "bodyHash": "reason" } (the failing run prints the hash).
// A one-line wrapper of a shared function (`function splitX(t) { return splitTopLevel(t, { … }); }`: the whole
// body is one `return call(…);`) is exempt at any floor: it states a plugin's spelling, the body lives in the shared
// function. MIN_BODY=<n> in the environment changes the floor (the committed one is 80).
//
// The Rust code of a language (`[workspace.metadata.languages]` in native/Cargo.toml) is read the same way: a function
// of it that another language's code or a core crate holds too belongs in a core crate. Every `fn` counts there, a
// method and a nested one as well; what is compiled for tests only does not. Only the block is compared, because one
// signature can be written in several ways (`Node`, `Node<'_>`, `&self`). The floor counts both, and half of it has to be
// the block: the `None` that two languages answer to one long method of a trait is no copy.
//
//   node scripts/check-plugin-helpers.mjs [plugins folder] [allow-list] [native folder]
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { posixFrom } from "./lib/files.mjs";
import { languageOf, nativeLanguages } from "./lib/native-crates.mjs";
import { ahead, isTestFile, rustFiles, rustTokens, withoutComments } from "./lib/rust-source.mjs";

const MIN_BODY = Number(process.env.MIN_BODY ?? 80);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pluginsDir = process.argv[2] ?? join(root, "src", "extractors", "plugins");
const allowPath = process.argv[3] ?? join(root, "scripts", "plugin-helpers-allow.json");
const nativeDir = process.argv[4] ?? (process.argv[2] ? null : join(root, "native"));

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") && !e.name.endsWith(".d.ts")) yield p;
  }
}

/** Top-level function declarations of a source text: { name, body } with the body from the parameter list on. */
function declarations(text) {
  const out = [];
  const re = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/gm;
  for (let m; (m = re.exec(text)); ) {
    const close = /\n}[ \t]*(?:\n|$)/.exec(text.slice(m.index));
    if (!close) continue;
    const full = text.slice(m.index, m.index + close.index + 2);
    out.push({ name: m[1], body: full.slice(full.indexOf(m[1]) + m[1].length) });
  }
  return out;
}

/** The declaration's whole body is one `return call(…);`. */
function isCallWrapper(body) {
  const clean = body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  // Anchored at the declaration's own parameter list and brace: `(params): Type { return call(…); }` and nothing else.
  const m = /^\s*\([^{}]*\)\s*(?::\s*[^{};]*)?\{\s*return\s+([\s\S]*?);?\s*\}\s*$/.exec(clean);
  if (!m || !/^[\w$.]+\(/.test(m[1]) || m[1].includes(";")) return false;
  // The returned expression is that one call: its first `(` closes at the very end.
  let depth = 0;
  for (let i = m[1].indexOf("("); i < m[1].length; i++) {
    if (m[1][i] === "(") depth++;
    else if (m[1][i] === ")" && --depth === 0) return i === m[1].length - 1;
  }
  return false;
}

function normalize(body) {
  return body.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1").replace(/\s+/g, "");
}

/** The functions of a plugin folder's file. */
function helpersOf({ path, text }) {
  const at = relative(pluginsDir, path);
  return declarations(text).filter((d) => !isCallWrapper(d.body)).map((d) => ({ folder: at.split(sep)[0], path: at, name: d.name, body: normalize(d.body) }));
}

/** The tokens of a Rust text as they are compared: without lifetimes, and without the comma that rustfmt puts after the last of several lines. */
const normalizeRust = (tokens) => tokens.filter((t, i) => t.kind !== "lifetime" && !(t.text === "," && /^[)\]}]$/.test(tokens[i + 1]?.text))).map((t) => t.text).join("");

/**
 * The functions of a Rust file, but for one whose whole body is one call of another function. `Ok(…)` and `Club { … }`
 * call none, and a call that is handed statements (`CLUBS.with(|clubs| { …; })`) holds a body of its own.
 */
async function rustHelpers(file, languages) {
  const at = posixFrom(nativeDir, file);
  const language = languageOf(at, languages);
  const tokens = withoutComments(await rustTokens(readFileSync(file, "utf8")));
  return tokens.flatMap((token, i) => {
    if (token.text !== "fn" || token.inTest || tokens[i + 1]?.kind !== "word") return [];
    const open = ahead(tokens, i + 2, /^[;{]$/);
    if (tokens[open]?.text !== "{") return [];
    const block = tokens.slice(open + 1, tokens[open].mate);
    if (block.at(-1)?.text === ";") block.pop();
    const from = Number(block[0]?.text === "return");
    const call = block.findIndex((t, k) => k >= from && !/^(?:\w+|::|\.|&)$/.test(t.text));
    const isCall = block[call]?.text === "(" && block[call].mate === open + block.length && !/^[A-Z]/.test(block[call - 1]?.text ?? "A");
    if (isCall && !block.some((t) => t.text === ";")) return [];
    const signature = normalizeRust(tokens.slice(i + 2, open));
    const body = normalizeRust(block);
    if (body.length < MIN_BODY / 2) return [];
    return [{ folder: language ?? `native/${at.split("/")[0]}`, core: language === null, path: `native/${at}`, name: tokens[i + 1].text, body, size: signature.length + body.length }];
  });
}

/** The bodies that more than one folder declares, one of them a language's. */
function findDuplicates(helpers) {
  const byHash = new Map();
  for (const helper of helpers) {
    if ((helper.size ?? helper.body.length) < MIN_BODY) continue;
    const hash = createHash("sha256").update(helper.body).digest("hex").slice(0, 12);
    byHash.set(hash, [...(byHash.get(hash) ?? []), helper]);
  }
  return [...byHash].filter(([, v]) => new Set(v.map((x) => x.folder)).size > 1 && v.some((x) => !x.core));
}

const allow = existsSync(allowPath) ? JSON.parse(readFileSync(allowPath, "utf8")) : {};
const files = [...walk(pluginsDir)].map((path) => ({ path, text: readFileSync(path, "utf8") }));
const native = nativeDir ? rustFiles(nativeDir).filter((file) => !isTestFile(posixFrom(nativeDir, file))) : [];
const languages = nativeDir ? nativeLanguages(nativeDir) : new Map();
const rust = await Promise.all(native.map((file) => rustHelpers(file, languages)));
const duplicates = findDuplicates([...files.flatMap(helpersOf), ...rust.flat()]);
const found = duplicates.filter(([hash]) => !(hash in allow));
for (const hash of Object.keys(allow)) {
  if (!duplicates.some(([h]) => h === hash)) console.warn(`plugin helpers: allow-list entry ${hash} matches no duplicate any more (${allow[hash]}); remove or update it`);
}
if (found.length) {
  console.error("Identical helper bodies declared in more than one plugin folder:");
  for (const [hash, where] of found) {
    console.error(`  ${hash}`);
    for (const w of where) console.error(`    ${w.path}  ${w.name}`);
  }
  console.error("Move one copy to a shared module (in Rust: a core crate) and import it, or add the hash to scripts/plugin-helpers-allow.json with the reason.");
  process.exit(1);
}
console.log(`plugin helpers: no identical body in two plugin folders (${files.length + native.length} files)`);
