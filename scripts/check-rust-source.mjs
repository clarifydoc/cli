#!/usr/bin/env node
/**
 * Holds the Rust sources of native/ to the rules of the TypeScript ones, without a Rust compiler (the suite runs it;
 * what a compiler sees is in scripts/check-rust.mjs):
 *
 *   language    core names no language: neither a name, a text (`"kotlin"`, `".kt"`, `"kt"` as `Path::extension` gives it,
 *               `"club.kt"`) nor a file or folder of a core crate does. The ids and file endings are those of the plugin
 *               registry (src/extractors/registry.ts). An id that is a word of its own (`go`, `batch`, `html`) counts as a
 *               whole text, as a file or folder, in `is_go` and `LANG_GO`, and in or after what means languages
 *               (`enum Language { Go }`, `Language::Go`, `plugins::go`). An ending that is one (`.page`) counts with its
 *               dot, and `.json` is no language's.
 *   dependency  a core crate depends on no crate of a language and on no grammar, and js-regex alone on `regress`; a
 *               language's crate depends on none of another language.
 *   global      nothing at module level changes while a file is read, so no reading can depend on the one before: no
 *               `static mut`, no `thread_local!`, no `static` that holds a cell, a lock or an atomic, itself or in its
 *               fields, and no `OnceLock` that is `set`, or computed from what the first caller hands over, or handed on
 *               itself (`&ROOT`), where a `set` is not seen. One that computes its value from nothing else on the first use
 *               is no such state.
 *   lint        a lint of Clippy is turned off by `#[expect(clippy::…, reason = "…")]` alone, which says why and fails
 *               once it is not needed. `allow` and `warn` do neither, nor does `[lints]` of a manifest.
 *   table       what `[workspace.metadata.languages]` of native/Cargo.toml says is there: a plugin folder, and paths of
 *               native/. It is the one place that tells the code of a language from core, the rest of native/.
 *
 * Tests are exempt but for `lint`: what is under `#[cfg(test)]`, a file `tests.rs`, and `tests/`, `benches/`,
 * `examples/`. An exception goes into scripts/rust-source-allow.json as { "<key>": "reason" } with the key a failure
 * prints; `<path>:language` covers a whole file, as one that is generated from the list of the languages, and
 * `<path>:dependency` the manifest of the crate that lists them all.
 *
 *   node scripts/check-rust-source.mjs [native folder] [allow-list]
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, isMain, posixFrom } from "./lib/files.mjs";
import { languageOf, nativeLanguages, nativeManifests } from "./lib/native-crates.mjs";
import { boundAt, isBinder } from "./lib/rust-names.mjs";
import { ahead, HOLE, importing, isTestFile, rustFiles, rustTokens, split } from "./lib/rust-source.mjs";

/** Languages named with a word that code uses for other things: `to_pascal_case`, `Kind::Less`, `core_data`. */
const ORDINARY = new Set(["batch", "c", "coredata", "go", "html", "less", "pascal", "r", "scheme", "sql", "velocity"]);
/** Before `::`, or before the braces of an import, what says that such a word is the language: `Language::Go`, `plugins::{go, c}`. */
const OF_LANGUAGES = /^(?:Self|[Pp]lugins?(?:Id|Kind)?|languages?|\w*Lang(?:uage)?(?:Id|Kind)?)$/;
/** File endings that are a word or a letter of their own without the dot. */
const ORDINARY_ENDING = /^\.(?:[a-z]|app|asd|bas|cls|cmd|component|drift|for|fs|inc|lsp|mysql|page|resource|tag|trigger|ui)$/;
/** File endings of data, which core reads and writes for every language. */
const DATA = new Set([".json", ".xml", ".yaml", ".yml"]);
/** The types whose value changes behind a shared reference. */
const CELL = /^(?:(?:Ref|Once|Unsafe|SyncUnsafe|Lazy)?Cell|Mutex|RwLock|ReentrantLock|Atomic(?:Bool|Ptr|[IU](?:8|16|32|64|128|size)))$/;

/** The words of a name or a text, and each two neighbours as one: `isTypeScript`, `type_script` → is, type, script, typescript. */
function wordsOf(text) {
  const words = text.replace(/([a-z0-9])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$3 $2").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...words, ...words.slice(1).map((word, i) => words[i] + word)];
}

/** The file ending that a text is or ends with, or undefined; the text may be a pattern (`\\.kts?$`) or a glob (`*.{kt,kts}`). */
function namedEnding(text, endings) {
  const listed = /\.\{([\w,]+)\}$/.exec(text)?.[1].split(",") ?? [text];
  if (listed.some((word) => endings.has(`.${word}`) && !ORDINARY_ENDING.test(`.${word}`))) return text;
  const [, before, ending] = /^(.*?)(\.[a-z][a-z0-9]*)\??\$?$/is.exec(text) ?? [];
  return endings.has(ending) && (/^\*?$/.test(before) || !ORDINARY_ENDING.test(ending)) ? text : undefined;
}

/**
 * The name before the `::` that `tokens[i]` stands behind, or behind the braces around it in an import; its own name
 * where the file imports it under another. For a variant that is declared, the name of its enum.
 */
function pathBefore(tokens, i, types) {
  let at = i - 1;
  // `#[default] Go`
  while (tokens[at]?.text === "]" && tokens[tokens[at].mate - 1]?.text === "#") at = tokens[at].mate - 2;
  if (/^[{,]$/.test(tokens[at]?.text)) while (at >= 0 && tokens[at].text !== "{" && !/^[;(]$/.test(tokens[at].text)) at = (tokens[at].mate < at ? tokens[at].mate : at) - 1;
  if (tokens[at]?.text === "{") at--;
  if (tokens[at - 1]?.text === "enum") return tokens[at].text;
  const name = tokens[at]?.text === "::" ? tokens[at - 1].text : "";
  return types.get(name)?.[0]?.text ?? name;
}

/** The language that a token names, or undefined. */
function namedLanguage({ tokens, types }, i, ids, endings) {
  const token = tokens[i];
  if (token.kind === "string") {
    if (/^(?:reason|doc)$/.test(tokens[i - 2]?.text) && tokens[i - 1].text === "=") return undefined;
    const whole = ids.has(token.value) ? token.value : namedEnding(token.value, endings);
    if (whole) return whole;
  } else if (token.kind !== "word") return undefined;
  const text = token.value ?? token.text;
  const long = wordsOf(text).filter((word) => ids.has(word) && !ORDINARY.has(word)).sort((a, b) => b.length - a.length)[0];
  if (long || token.kind === "string") return long;
  const plain = text.toLowerCase();
  if (ids.has(plain) && OF_LANGUAGES.test(pathBefore(tokens, i, types))) return plain;
  return /^(?:is|lang|language)_([a-z]+)$/.exec(plain)?.slice(1).find((word) => ids.has(word));
}

/** The tokens of a type from `from` to `to` that say what it stores: not what a function in it takes or gives. */
function stored(tokens, from, to) {
  const held = [];
  for (let i = from; i < to; i++) {
    held.push(tokens[i]);
    if (!/^(?:fn|Fn|FnMut|FnOnce)$/.test(tokens[i].text) || tokens[i + 1]?.text !== "(") continue;
    i = tokens[i + 1].mate;
    if (tokens[i + 1]?.text === "->") i = ahead(tokens, i + 1, /^[,;=]$/) - 1;
  }
  return held;
}

/** The `static`s of a file: `{ name, line, inTest, local, changes, type, isLock }`, `type` being the tokens between `:` and `=`. */
function staticsOf(tokens, types) {
  const locals = tokens.flatMap((t, i) => (t.text === "thread_local" && tokens[i + 1]?.text === "!" && tokens[i + 2]?.mate ? [[i, tokens[i + 2].mate]] : []));
  return tokens.flatMap((token, i) => {
    if (token.text !== "static" || token.kind !== "word") return [];
    let at = i + 1;
    while (/^(?:mut|ref)$/.test(tokens[at]?.text)) at++;
    if (tokens[at]?.kind !== "word" || tokens[at + 1]?.text !== ":") return [];
    const type = stored(tokens, at + 2, ahead(tokens, at + 2, /^[=;]$/));
    const isLock = type.some((t) => t.text === "OnceLock" || types.get(t.text)?.[0]?.text === "OnceLock");
    return [{ name: tokens[at].text, line: tokens[at].line, inTest: token.inTest, changes: tokens[i + 1].text === "mut", local: locals.some(([from, to]) => i > from && i < to), type, isLock }];
  });
}

/**
 * The types a file declares, by name, with the tokens of what they hold; an import under another name counts as one. Two
 * of one name, in two modules, are read as one that holds both.
 */
function typesOf(tokens) {
  const types = new Map();
  const inUse = importing(tokens);
  const add = (name, held) => types.set(name, [...(types.get(name) ?? []), ...held]);
  tokens.forEach((token, i) => {
    const name = tokens[i + 1];
    if (token.kind !== "word" || name?.kind !== "word") return;
    if (token.text === "as" && inUse[i]) add(name.text, [tokens[i - 1]]);
    if (!/^(?:struct|enum|union|type)$/.test(token.text)) return;
    const end = ahead(tokens, i + 2, /^[;{]$/);
    const close = tokens[end]?.mate ?? end;
    // Not the names: a field's stands before a colon, a variant's first.
    const held = token.text === "enum" ? split(tokens, end + 1, close, ",").flatMap((part) => stored(tokens, part.from, part.to).filter((t, k, own) => own.slice(0, k).some((before) => before.kind === "word" || before.text === "("))) : stored(tokens, i + 2, close);
    add(name.text, held.filter((t, k) => held[k + 1]?.text !== ":"));
  });
  return types;
}

/** Of the files that declare a name, those that `file` means with it: itself, else those of its crate, else all. */
function nearest(file, declaring) {
  if (declaring.includes(file)) return [file];
  const near = declaring.filter((f) => f.path.split("/")[0] === file.path.split("/")[0]);
  return near.length > 0 ? near : declaring;
}

/** The first type among `held` that `wanted` matches, in what the sources declare of it too. */
function typeAmong(held, wanted, file, files, seen = new Set()) {
  for (const { kind, text } of held) {
    if (kind !== "word" || seen.has(`${file.path} ${text}`)) continue;
    seen.add(`${file.path} ${text}`);
    if (!file.types.has(text) && wanted.test(text)) return text;
    for (const f of nearest(file, files.filter((g) => g.types.has(text)))) {
      const found = typeAmong(f.types.get(text), wanted, f, files, seen);
      if (found) return found;
    }
  }
  return null;
}

/** The names that the text `tokens[at]` of a `format!` reads from around it: `{club}`, `{:width$}`. */
function readInText(tokens, at) {
  const names = [...tokens[at].value.matchAll(HOLE)].flatMap(([, name = "", form = ""]) => [name.trim(), ...[...form.matchAll(/(\w+)\$/g)].map((m) => m[1])]).filter((name) => /^[a-z_]\w*$/.test(name));
  if (names.length === 0) return names;
  let open = at - 1;
  while (open >= 0 && !(tokens[open].mate > at)) open = Math.min(open, tokens[open].mate ?? open) - 1;
  if (tokens[open - 1]?.text !== "!") return [];
  const given = new Set(split(tokens, open + 1, tokens[open].mate, ",").filter((part) => tokens[part.from + 1]?.text === "=").map((part) => tokens[part.from].text));
  return names.filter((name) => !given.has(name));
}

/** The first local name from around `tokens[call]` that `tokens[from, to)` reads, or undefined. */
function readFromAround(tokens, from, to, call) {
  for (let at = from; at < to; at++) {
    const { kind, text } = tokens[at];
    // Not a method, a field's name, a module or a macro, and not where the function names its own.
    const reads = kind === "word" && tokens[at - 1].text !== "." && !/^(?:[:=!]|::)$/.test(tokens[at + 1]?.text) && !isBinder(tokens, at);
    const names = reads ? [text] : kind === "string" ? readInText(tokens, at) : [];
    const name = names.find((n) => {
      const bound = boundAt(tokens, at, n);
      return bound?.item === false && bound.from <= call;
    });
    if (name) return name;
  }
  return undefined;
}

/**
 * Where a file gives a `OnceLock` a value that can differ from run to run, or may: `{ names, how, itself }`, `names` being
 * the words the lock is reached by (`ROOT.set(…)`, `ALL.root.set(…)`, `OnceLock::set(&ROOT, …)`). `itself` says that the
 * lock is handed on (`&ROOT`), which says nothing of a value that has one in a field.
 */
function fillsOf({ tokens, types, statics }) {
  const found = (names, how, itself = false) => [{ names: new Set(names.flatMap((t) => [t.text, types.get(t.text)?.[0]?.text])), how, itself }];
  return tokens.flatMap((token, i) => {
    if (token.inTest) return [];
    if (token.text === "&") {
      let last = i + 1;
      while (tokens[last + 1]?.text === "::") last += 2;
      const asked = tokens[i - 1]?.text === "(" && tokens[i - 3]?.text === "::" && /^(?:get|set|get_or_init)$/.test(tokens[i - 2].text);
      if (asked || tokens[last]?.kind !== "word" || /^(?:[.[(!]|::)$/.test(tokens[last + 1]?.text)) return [];
      const bound = boundAt(tokens, last, tokens[last].text);
      // A local, or a constant of this file.
      if (bound?.item === false || (bound && !bound.path && !statics.some((s) => s.name === tokens[last].text))) return [];
      return found([tokens[last]], "is handed on itself, where a `set` is not seen", true);
    }
    if (!/^(?:set|get_or_init)$/.test(token.text) || tokens[i + 1]?.text !== "(") return [];
    const close = tokens[i + 1].mate;
    const names = [];
    let [from, at] = [i + 2, i - 1];
    if (tokens[at]?.text === "::") {
      const [lock] = split(tokens, i + 2, close, ",");
      if (lock) names.push(...tokens.slice(lock.from, lock.to));
      from = (lock?.to ?? close) + 1;
    } else if (tokens[at]?.text === ".") {
      for (; /^(?:\.|::|\w+|[)\]])$/.test(tokens[at]?.text); at = (tokens[at].mate ?? at) - 1) names.push(tokens[at]);
    }
    if (token.text === "set") return found(names, "is set after the start");
    const taken = readFromAround(tokens, from, close, i);
    return taken ? found(names, `is computed from \`${taken}\`, so the first caller decides it for all`) : [];
  });
}

/** The attributes of a file, each as the tokens between its brackets. */
const attributesOf = (tokens) =>
  tokens.flatMap((t, i) => {
    const open = t.text === "#" ? (tokens[i + 1]?.text === "!" ? i + 2 : i + 1) : -1;
    return tokens[open]?.text === "[" && tokens[open].mate ? [tokens.slice(open + 1, tokens[open].mate)] : [];
  });

/** The levels an attribute gives to lints of Clippy: `{ level, lint, line, reason }`. */
function clippyLevels(attribute) {
  return attribute.flatMap((token, i) => {
    if (!/^(?:allow|warn|expect)$/.test(token.text) || attribute[i + 1]?.text !== "(") return [];
    let depth = 0;
    const end = attribute.findIndex((t, k) => k > i && (depth += t.text === "(" ? 1 : t.text === ")" ? -1 : 0) === 0);
    const named = attribute.slice(i + 2, end);
    const lints = named.flatMap((t, k) => (t.text === "clippy" ? [`clippy::${named[k + 2]?.text}`] : t.text === "warnings" ? ["warnings"] : []));
    const reason = named.some((t, k) => t.text === "reason" && named[k + 1]?.text === "=" && named[k + 2]?.value?.trim());
    return lints.map((lint) => ({ level: token.text, lint, line: token.line, reason }));
  });
}

/**
 * What the sources under `folder` (native/) break: `{ path, line, rule, name, why }`. `ids` are the languages, `endings`
 * their file endings and `plugins` the plugin folders.
 */
export async function rustSourceProblems(folder, { ids, endings, plugins }) {
  const problems = [];
  const report = (path, line, rule, name, why) => problems.push({ path: `native/${path}`, line, rule, name, why });
  const [languages, known, closed] = [nativeLanguages(folder), new Set(ids), new Set(endings.filter((ending) => !DATA.has(ending)))];
  for (const [language, places] of languages) {
    if (!plugins.includes(language)) report("Cargo.toml", 1, "table", language, "is no folder of src/extractors/plugins/");
    for (const place of places) if (!existsSync(join(folder, place))) report("Cargo.toml", 1, "table", place, `is not in native/, though it is said to be ${language}'s`);
  }
  const files = [];
  for (const file of rustFiles(folder)) {
    const path = posixFrom(folder, file);
    const tokens = await rustTokens(readFileSync(file, "utf8"));
    const types = typesOf(tokens);
    files.push({ path, tokens, test: isTestFile(path), core: languageOf(path, languages) === null, types, statics: staticsOf(tokens, types) });
  }
  /** How a `OnceLock` gets its value, where that can differ from one run to the next: by the `static`'s file and name. */
  const filled = new Map();
  for (const file of files.filter((f) => !f.test))
    for (const { names, how, itself } of fillsOf(file))
      for (const name of names)
        for (const { path, statics } of nearest(file, files.filter((f) => f.statics.some((s) => s.name === name))))
          if (!itself || statics.some((s) => s.name === name && s.isLock)) filled.set(`${path} ${name}`, how);
  const crates = nativeManifests(folder);
  for (const { path, allows } of crates) for (const lint of allows) report(path, 1, "lint", lint, "a manifest turns it off for a whole crate: write #[expect(…, reason = \"…\")] where it is needed");
  /** Whose crate a dependency is: a language, or null. */
  const ownerOf = (dependency) => languageOf(crates.find((c) => c.name === dependency)?.folder ?? "", languages);
  for (const crate of crates.filter((c) => c.name !== "")) {
    const owner = languageOf(crate.folder, languages);
    if (owner !== null) {
      for (const dependency of crate.dependsOn) {
        const other = ownerOf(dependency);
        if (other && other !== owner) report(crate.path, 1, "dependency", dependency, `is ${other}'s, and ${crate.name} is ${owner}'s: what both need goes into a crate of core`);
      }
      continue;
    }
    const own = known.has(crate.name) ? crate.name : wordsOf(crate.name).find((word) => known.has(word) && !ORDINARY.has(word));
    if (own) report(crate.path, 1, "language", own, `a core crate is called ${crate.name}`);
    for (const dependency of crate.dependsOn) {
      const language = ownerOf(dependency);
      if (language || /^tree.sitter.(?!language$)/.test(dependency)) report(crate.path, 1, "dependency", dependency, `is ${language ? `${language}'s` : "a grammar"}, and ${crate.name} is a core crate`);
      if (dependency === "regress" && crate.name !== "js_regex") report(crate.path, 1, "dependency", dependency, "patterns run through js_regex, where they are checked");
    }
  }
  for (const file of files) {
    const { path, tokens } = file;
    for (const { level, lint, line, reason } of attributesOf(tokens).flatMap(clippyLevels)) {
      if (level !== "expect") report(path, line, "lint", lint, `write #[expect(${lint}, reason = "…")], not ${level}`);
      else if (!reason) report(path, line, "lint", lint, "say why: #[expect(…, reason = \"…\")]");
    }
    if (file.test) continue;
    for (const s of file.statics) {
      if (s.inTest) continue;
      const type = typeAmong(s.type, CELL, file, files);
      const how = typeAmong(s.type, /^OnceLock$/, file, files) && filled.get(`${path} ${s.name}`);
      const why = s.changes ? "is a static mut" : s.local ? "is a thread_local!" : type ? `holds ${type}` : how;
      if (why) report(path, s.line, "global", s.name, `${why}: hand the value to the functions that need it`);
    }
    if (!file.core) continue;
    const place = path.slice(0, -".rs".length).split("/").find((part) => known.has(part));
    if (place) report(path, 1, "language", place, "a file or folder of a core crate is called after a language");
    const seen = new Set();
    tokens.forEach((token, i) => {
      const language = token.inTest ? undefined : namedLanguage(file, i, known, closed);
      if (!language || seen.has(language)) return;
      seen.add(language);
      report(path, token.line, "language", language, `core names a language in ${token.text.slice(0, 60)}: take it from the caller, or move the code to the language's crate`);
    });
  }
  return problems;
}

/** The languages and file endings of the plugin registry, read by a Node that takes TypeScript. */
export function registeredLanguages() {
  const code = `
    const registry = await import(${JSON.stringify(pathToFileURL(join(CLI_ROOT, "src", "extractors", "registry.ts")).href)});
    console.log(JSON.stringify({ ids: registry.REGISTERED_LANGUAGES, endings: Object.keys(registry.EXTENSION_TO_LANGUAGE) }));`;
  const flags = ["--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--import", pathToFileURL(join(CLI_ROOT, "scripts", "lib", "ts-register.mjs")).href];
  const { ids, endings } = JSON.parse(execFileSync(process.execPath, [...flags, "--input-type=module", "-e", code], { encoding: "utf8" }));
  const plugins = readdirSync(join(CLI_ROOT, "src", "extractors", "plugins"), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  return { ids, endings, plugins };
}

if (isMain(import.meta.url)) {
  const folder = process.argv[2] ?? join(CLI_ROOT, "native");
  const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "rust-source-allow.json"));
  const allowed = ({ path, rule, name }) => allow.allows(`${path}:${rule}:${name}`) || (/^(?:language|dependency)$/.test(rule) && allow.allows(`${path}:${rule}`));
  const found = (await rustSourceProblems(folder, registeredLanguages())).filter((p) => !allowed(p));
  for (const p of found) console.error(`${p.path}:${p.line}  ${p.rule}  ${p.name}: ${p.why}\n    allow key: ${JSON.stringify(`${p.path}:${p.rule}:${p.name}`)}`);
  const stale = allow.unused();
  for (const [key] of stale) console.error(`scripts/rust-source-allow.json: ${JSON.stringify(key)} allows nothing any more: remove it`);
  if (found.length + stale.length > 0) {
    console.error(`\nrust sources: ${found.length + stale.length} problem(s)`);
    process.exit(1);
  }
  console.log(`rust sources: every rule holds (${rustFiles(folder).length} files)`);
}
