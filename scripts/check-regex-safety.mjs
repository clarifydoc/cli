#!/usr/bin/env node
// Fails on the regular-expression shapes the repository's code scanning (CodeQL) reports, before a push does:
//
//  1. escape  — a hand-rolled escape of text built into a pattern (`name.replace(/\$/g, "\\$")`) that escapes some
//               metacharacters and leaves others (a backslash first). Use `escapeRegex` from
//               src/extractors/plugins/shared/path-utils.ts, the one function allowed to write such a replace.
//  2. nested  — a repeated group with a run inside that can swallow a whole iteration of the group and is not stopped
//               by what follows it (`(?:\s+as\s+[^()]+?)*`, `(?:…|\.x\([\s\S]*\))*`, `(\w+\s?)*`; not `(?:"[^"]*"|x)*`,
//               whose run ends at a quote): two ways to split the same text, so a failing match backtracks exponentially. Make the inner run stop at a character the group needs
//               (`[^,]+` before a `,`), or take the repeated part out of the group.
//  3. separator — a repeated group holding two unbounded runs of the same characters with an optional part between
//               them, or across the join of two iterations (`(?:\s*,?\s*\w+::\*)+`): the run between two items can be
//               split between the two runs at every position, so a failing match is polynomial in the run. Read the
//               items one at a time, or make the separator not optional.
//  4. trailing — a pattern that starts with an unbounded run of characters and ends right after it at `$`
//               (`/\s+$/`, `/[\s(]+$/`): nothing fixes where a match starts, so the engine retries the run from every
//               position of a long run that is not at the end, and the cost is quadratic. Find the run's start with a
//               backward scan (`trimEnd`, a loop), or put a fixed character in front of it.
//  5. adjacent — two unbounded runs of shared characters in one sequence with an optional group (and nothing else
//               mandatory) between them, and a part after them that rejects (`\s*(?:\[[^\]]*\])?\s*\(`): adjacent when the
//               group is empty, so a failing match splits the one stretch between them at every position (polynomial).
//               Put the first run inside the group (`(?:\s*\[…\])?\s*\(`). Checked in the readers of router mounts only
//               (ADJACENT_FILES below); `REGEX_SAFETY_ADJACENT=all` lists the shape everywhere.
//  6. comment — an HTML comment matched (`<!--…-->`) or its end checked (`\*\/|-->`, `-->|\]\]>`) as `-->` only: an HTML comment
//               also ends at `--!>`, so write `--!?>`.
//
// In the Rust sources of native/ the same rules read every `js_regex!`, `dynamic` and `JsRegex::new`, whose text is put
// together from literals, consts, `concat!` and `format!` (an argument reads as one letter), and there are two more:
//
//  7. unread — a pattern whose text is not where it is compiled (a parameter, what a function returns, a constant that
//               each implementation of a trait gives), or where several constants could be meant.
//  8. engine — `regress` named outside native/js-regex/, which would run a pattern past this check.
//
// Every regex literal and every `RegExp(…)` / `new RegExp(…)` built from string literals, templates (a `${…}` reads
// as one letter) and `+` of them is read with tree-sitter's TypeScript grammar, in src/ (tests included) and scripts/; the Rust
// sources with its Rust grammar. The nested rule is a heuristic:
// it reasons about what each part can match over a sample of characters, and it does not see polynomial
// (quadratic) shapes — code scanning still runs on every push, and its alerts are read after it.
// A shape kept on purpose goes in scripts/regex-safety-allow.json as { "<path from the cli root>:<rule>:<pattern>": "reason" }.
// An entry nothing needs any more fails too: it would excuse the next pattern written the same way in that file.
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { allowList } from "./lib/allow-list.mjs";
import { CLI_ROOT, posixFrom } from "./lib/files.mjs";
import { typescriptParser } from "./lib/parsers.mjs";
import { constantsOf } from "./lib/rust-names.mjs";
import { rustPatterns } from "./lib/rust-patterns.mjs";
import { rustFiles, rustTokens } from "./lib/rust-source.mjs";

// The sources and the scripts beside them: code scanning reads both.
const srcDirs = process.argv[2] ? [process.argv[2]] : [join(CLI_ROOT, "src"), join(CLI_ROOT, "scripts")];
const rustDir = process.argv[2] ?? join(CLI_ROOT, "native");
const allow = allowList(process.argv[3] ?? join(CLI_ROOT, "scripts", "regex-safety-allow.json"));
const ESCAPE_HOME = join("extractors", "plugins", "shared", "path-utils.ts");
// The `adjacent` rule reads the readers of router mounts and pairs, and the whole-text patterns rewritten in E-635 (go/huma,
// Angular outputs, glob and computed imports, Solidity imports, C# reachability, Rust fn heads, Convex constants, Vue router
// calls, router inits, Pascal conditional blocks, the license scan), whose patterns run over a whole text (a whitespace
// run there is not bounded by a line). The same shape is the idiom of the per-line patterns elsewhere (about two hundred of
// them), so it is checked only here; `REGEX_SAFETY_ADJACENT=all` lists it everywhere.
const ADJACENT_FILES = /(?:^|\/)(?:scala\/http4s|java-kotlin\/routes\/ktor|go\/router-fn-resolver|javascript\/routes\/express-(?:router-functions|mounted-routers)|rust\/nest-resolver|shared\/router-functions|go\/huma|javascript\/events|javascript\/path-references|solidity\/index|csharp\/reachability|rust\/data-sources|javascript\/routes\/(?:convex|file-based|verb-shapes)|pascal\/directives)\.ts$|(?:^|\/)core\/security-scanner\.ts$/;
const ADJACENT_ALL = process.env.REGEX_SAFETY_ADJACENT === "all";
/** The TypeScript files a Rust file is written from: the `adjacent` rule follows the code. */
const PORTED_FROM = /^[ \t]*\/\/[ \t]*port:[ \t]*(\S+?)#/gm;
/** The crate behind `js_regex!`: it alone names the engine, and it is handed its patterns by the others. */
const RUST_HOME = /(?:^|\/)js-regex\//;

function* walk(dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && !e.name.startsWith(".")) yield* walk(p);
    } else if (/\.(?:ts|mjs|js)$/.test(e.name) && !e.name.endsWith(".d.ts")) yield p;
  }
}

// ── A small reader of JavaScript regex syntax: sets of characters over a sample alphabet, groups, quantifiers ──

const SAMPLE = [];
for (let c = 0x20; c < 0x7f; c++) SAMPLE.push(String.fromCharCode(c));
SAMPLE.push("\t", "\n", "\r", "é", "中");
const ALL = new Set(SAMPLE);
const setOf = (pred) => new Set(SAMPLE.filter(pred));
const CLASS = {
  d: setOf((c) => /\d/.test(c)), D: setOf((c) => /\D/.test(c)),
  w: setOf((c) => /\w/.test(c)), W: setOf((c) => /\W/.test(c)),
  s: setOf((c) => /\s/.test(c)), S: setOf((c) => /\S/.test(c)),
};

/** The node tree of `source`: { alts: [[node]] }, node = { kind: "set", set } | { kind: "group", alts } with min/max. */
function parseRegex(source, flags = "") {
  let i = 0;
  const dotAll = flags.includes("s");
  const ignoreCase = flags.includes("i");
  const lit = (ch) => (ignoreCase ? setOf((c) => c.toLowerCase() === ch.toLowerCase()) : new Set(ALL.has(ch) ? [ch] : []));

  function escapeAt() {
    // at a backslash outside a class: returns { set } or null for a zero-width escape
    const ch = source[i + 1];
    i += 2;
    if (ch === undefined) return { set: new Set() };
    if (CLASS[ch]) return { set: CLASS[ch] };
    if (ch === "b" || ch === "B") return { assert: true };
    if (/[1-9]/.test(ch)) { while (/\d/.test(source[i] ?? "")) i++; return null; }
    if (ch === "k" && source[i] === "<") { i = source.indexOf(">", i) + 1 || source.length; return null; }
    if (ch === "p" || ch === "P") { if (source[i] === "{") i = source.indexOf("}", i) + 1 || source.length; return { set: CLASS.w }; }
    if (ch === "u") { const m = /^\{[0-9a-fA-F]+\}|^[0-9a-fA-F]{4}/.exec(source.slice(i)); const hex = m ? m[0].replace(/[{}]/g, "") : ""; if (m) i += m[0].length; return { set: lit(String.fromCodePoint(parseInt(hex || "0", 16))) }; }
    if (ch === "x") { const hex = source.slice(i, i + 2); i += 2; return { set: lit(String.fromCharCode(parseInt(hex, 16) || 0)) }; }
    if (ch === "c") { i++; return { set: new Set() }; }
    const named = { n: "\n", r: "\r", t: "\t", f: "\f", v: "\v", 0: "\0" }[ch];
    return { set: lit(named ?? ch) };
  }

  function classAt() {
    // at `[`: a character class
    i++;
    let negate = false;
    if (source[i] === "^") { negate = true; i++; }
    const members = new Set();
    let first = true;
    while (i < source.length && (source[i] !== "]" || first)) {
      first = false;
      let from;
      if (source[i] === "\\") {
        const ch = source[i + 1];
        if (CLASS[ch]) { for (const c of CLASS[ch]) members.add(c); i += 2; continue; }
        const e = escapeAt();
        from = e ? [...e.set][0] : undefined;
        if (!e || from === undefined) continue;
      } else from = source[i++];
      if (source[i] === "-" && source[i + 1] !== "]" && i + 1 < source.length) {
        i++;
        let to;
        if (source[i] === "\\") { const e = escapeAt(); to = e ? [...e.set][0] : from; } else to = source[i++];
        for (const c of SAMPLE) if (c >= from && c <= (to ?? from)) members.add(c);
        if (ignoreCase) for (const c of SAMPLE) if (c.toLowerCase() >= from.toLowerCase() && c.toLowerCase() <= (to ?? from).toLowerCase()) members.add(c);
      } else for (const c of lit(from)) members.add(c);
    }
    i++; // the `]`
    return negate ? setOf((c) => !members.has(c)) : members;
  }

  function quantifierAt(node) {
    const q = /^(?:\*|\+|\?|\{(\d+)(?:(,)(\d*))?\})\??/.exec(source.slice(i));
    if (!q) return node;
    i += q[0].length;
    const head = q[0][0];
    if (head === "*") return { ...node, min: 0, max: Infinity };
    if (head === "+") return { ...node, min: 1, max: Infinity };
    if (head === "?") return { ...node, min: 0, max: 1 };
    const min = Number(q[1]);
    return { ...node, min, max: q[2] ? (q[3] ? Number(q[3]) : Infinity) : min };
  }

  function alternatives() {
    const alts = [[]];
    while (i < source.length && source[i] !== ")") {
      const ch = source[i];
      if (ch === "|") { alts.push([]); i++; continue; }
      let node = null;
      if (ch === "(") {
        const look = /^\(\?(?:[=!]|<[=!])/.exec(source.slice(i));
        if (look) { i += look[0].length; alternatives(); i++; alts[alts.length - 1].push(quantifierAt({ kind: "assert", min: 1, max: 1 })); continue; }
        const head = /^\(\?(?::|<[A-Za-z_$][\w$]*>)?|^\(/.exec(source.slice(i));
        i += head[0].length;
        const inner = alternatives();
        i++; // the `)`
        node = { kind: "group", alts: inner, min: 1, max: 1 };
      } else if (ch === "[") node = { kind: "set", set: classAt(), min: 1, max: 1 };
      else if (ch === "\\") { const e = escapeAt(); if (!e) { quantifierAt({}); continue; } node = e.assert ? { kind: "assert", min: 1, max: 1 } : { kind: "set", set: e.set, min: 1, max: 1 }; }
      else if (ch === "^" || ch === "$") { i++; node = { kind: "assert", at: ch, min: 1, max: 1 }; }
      else if (ch === ".") { i++; node = { kind: "set", set: dotAll ? ALL : setOf((c) => c !== "\n" && c !== "\r"), min: 1, max: 1 }; }
      else { i++; node = { kind: "set", set: lit(ch), min: 1, max: 1 }; }
      alts[alts.length - 1].push(quantifierAt(node));
    }
    return alts;
  }

  return { alts: alternatives() };
}

const covers = (outer, inner) => [...inner].every((c) => outer.has(c));

/** Whether the run `b` can match a whole iteration of `alt`: every part the iteration must match is inside b's set. */
function swallows(alt, b) {
  let mandatory = 0;
  for (const n of alt) {
    if (n.min === 0 || n.kind === "assert") continue;
    mandatory++;
    if (n.kind === "set" ? !covers(b.set, n.set) : !n.alts.some((a) => swallows(a, b))) return false;
  }
  return mandatory > 0;
}

/** Whether `b` can also match everything `tail` must match: a run that can, can carry on into the next iteration. */
function passesOver(tail, b) {
  for (const n of tail) {
    if (n.min === 0 || n.kind === "assert") continue;
    if (n.kind === "set" ? !covers(b.set, n.set) : !n.alts.some((a) => passesOver(a, b))) return false;
  }
  return true;
}

/** Each unbounded run inside `alts`, with what its own iteration still needs after it (inner tails first). */
function* runsWithTails(alts, outerTail) {
  for (const alt of alts)
    for (let k = 0; k < alt.length; k++) {
      const n = alt[k];
      const tail = [...alt.slice(k + 1), ...outerTail];
      if (n.kind === "set" && n.max === Infinity && n.set.size > 0) yield { b: n, tail };
      if (n.kind === "group") yield* runsWithTails(n.alts, tail);
    }
}

/**
 * A repeated group with an unbounded run inside that can swallow one of the group's whole iterations and is not
 * stopped by what follows it: the same text then splits into iterations in more ways than one.
 */
function nestedRepetition(tree) {
  // Only a group something after it can still reject: at the very end of a pattern the first way through succeeds.
  const canFail = (tail) => tail.some((n) => n.min > 0 && (n.kind !== "group" || n.alts.every((a) => canFail(a))));
  const visit = (alts, outerTail) => {
    for (const alt of alts)
      for (let k = 0; k < alt.length; k++) {
        const n = alt[k];
        if (n.kind !== "group") continue;
        const after = [...alt.slice(k + 1), ...outerTail];
        if (n.max === Infinity && canFail(after)) {
          for (const { b, tail } of runsWithTails(n.alts, [])) if (passesOver(tail, b) && n.alts.some((a) => swallows(a, b))) return true;
        }
        if (visit(n.alts, after)) return true;
      }
    return false;
  };
  return visit(tree.alts, []);
}

/** Whether a repeated group's iteration holds two runs of shared characters with only optional parts between them. */
function ambiguousSeparator(tree) {
  const optional = (n) => n.min === 0 || n.kind === "assert";
  // Only a group something after it can still reject: at the very end of a pattern the first way through succeeds.
  const canFail = (tail) => tail.some((n) => n.min > 0 && (n.kind !== "group" || n.alts.every((a) => canFail(a))));
  const visit = (alts, outerTail) => {
    for (const alt of alts)
      for (let k = 0; k < alt.length; k++) {
        const n = alt[k];
        if (n.kind !== "group") continue;
        const after = [...alt.slice(k + 1), ...outerTail];
        if (n.max === Infinity && canFail(after)) {
          for (const a of n.alts) {
            const seq = [...a, ...a]; // the end of one iteration runs into the start of the next
            for (let i = 0; i < a.length; i++) {
              const x = seq[i];
              if (x.kind !== "set" || x.max !== Infinity) continue;
              for (let j = i + 1; j < seq.length; j++) {
                const y = seq[j];
                // Directly adjacent runs are the nested rule's business; an optional part between them is the separator.
                if (j > i + 1 && y.kind === "set" && y.max === Infinity && [...y.set].some((c) => x.set.has(c))) return true;
                if (!optional(y)) break;
              }
            }
          }
        }
        if (visit(n.alts, after)) return true;
      }
    return false;
  };
  return visit(tree.alts, []);
}

/**
 * Two unbounded runs of shared characters in one sequence with only optional parts between them (`\s*(?:\[[^\]]*\])?\s*\(`,
 * `\s*,?\s*x`, `\s*\s*x`): when the optional part matches nothing the runs are adjacent, and a failing match tries every way of
 * splitting the one stretch between them, polynomial in its length. Not a repeated group's business only: the sequence can sit anywhere.
 */
function adjacentRuns(tree) {
  const optional = (n) => n.min === 0 || n.kind === "assert";
  const overlaps = (a, b) => [...a].some((c) => b.has(c));
  /** Whether what follows must reject the stretch the two runs share: a mandatory part that no run of those characters absorbs, or `$`. */
  const rejects = (tail, x) => {
    for (let i = 0; i < tail.length; i++) {
      const n = tail[i];
      if (n.kind === "assert") {
        if (n.at === "$") return true;
        continue;
      }
      if (n.kind === "set") {
        if (n.max === Infinity && overlaps(n.set, x.set)) return false;
        if (n.min > 0) return true;
        continue;
      }
      if (n.min === 0) continue;
      const rest = tail.slice(i + 1);
      return n.alts.every((a) => rejects([...a, ...rest], x));
    }
    return false;
  };
  const visit = (alts, outerTail) => {
    for (const alt of alts)
      for (let k = 0; k < alt.length; k++) {
        const x = alt[k];
        if (x.kind === "set" && x.max === Infinity && x.set.size > 0) {
          let group = false;
          for (let j = k + 1; j < alt.length; j++) {
            const y = alt[j];
            if (y.kind === "set" && y.max === Infinity && overlaps(y.set, x.set) && group && rejects([...alt.slice(j + 1), ...outerTail], x)) return true;
            if (!optional(y)) break;
            if (y.kind === "group") group = true;
          }
        }
        if (x.kind === "group" && visit(x.alts, [...alt.slice(k + 1), ...outerTail])) return true;
      }
    return false;
  };
  return visit(tree.alts, []);
}

/** A pattern whose only unbounded part is a run at its start, directly before `$`: tried from every position of a long run. */
function trailingRun(tree) {
  return tree.alts.some((alt) => {
    const nodes = alt.filter((n) => !(n.kind === "assert" && n.at === undefined && n.min === 0));
    if (nodes.length !== 2) return false;
    const [run, end] = nodes;
    return run.kind === "set" && run.max === Infinity && run.set.size > 0 && end.kind === "assert" && end.at === "$";
  });
}

// ── Reading the sources ──

const parser = await typescriptParser();

/** A string literal's value: the escapes a pattern can hold, read as JavaScript reads them. */
function cook(body) {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r?\n|[\s\S])/g, (_, e) => {
    if (e[0] === "u") return String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ""), 16));
    if (e[0] === "x") return String.fromCharCode(parseInt(e.slice(1), 16));
    return { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v", 0: "\0" }[e] ?? (e.includes("\n") ? "" : e);
  });
}

/** A template's text, a `${…}` read as `X`; raw for `String.raw`. */
function templateText(node, raw) {
  let text = "";
  let at = node.startIndex + 1;
  for (const c of node.namedChildren) {
    if (c.type !== "template_substitution") continue;
    const part = node.tree.rootNode.text.slice(at, c.startIndex);
    text += (raw ? part : cook(part)) + "X";
    at = c.endIndex;
  }
  const tail = node.tree.rootNode.text.slice(at, node.endIndex - 1);
  return text + (raw ? tail : cook(tail));
}

/** The text of a pattern built from literals: strings, templates and `+` of them; null for anything else. */
function literalText(node) {
  if (!node) return null;
  if (node.type === "string") return cook(node.text.slice(1, -1));
  if (node.type === "template_string") return templateText(node, false);
  if (node.type === "call_expression" && node.childForFieldName("function")?.text === "String.raw") {
    const t = node.childForFieldName("arguments");
    return t?.type === "template_string" ? templateText(t, true) : null;
  }
  if (node.type === "parenthesized_expression") return literalText(node.namedChildren[0]);
  if (node.type === "binary_expression" && node.childForFieldName("operator")?.text === "+") {
    const l = literalText(node.childForFieldName("left"));
    const r = literalText(node.childForFieldName("right"));
    return l !== null && r !== null ? l + r : null;
  }
  return null;
}

/**
 * An escape that leaves the backslash itself unescaped, or replaces only the first match (no `g`): what it escapes
 * can then be undone by a backslash in the input. An escape that leaves `*` or `?` out on purpose (a glob turned into
 * a pattern) is fine.
 */
function partialEscape(source, flags) {
  if (!flags.includes("g")) return true;
  let tree;
  try { tree = parseRegex(source, flags); } catch { return true; }
  const escapesBackslash = (alts) => alts.some((alt) => alt.some((n) => (n.kind === "set" && n.set.has("\\")) || (n.kind === "group" && escapesBackslash(n.alts))));
  return !escapesBackslash(tree.alts);
}

/** The unsafe shapes of one pattern. `files` are the sources its code comes from. */
function shapes(line, source, flags, files) {
  const found = [];
  // An HTML comment matcher (`<!--`), or a comment-end check beside `*/` or `]]>`; a Mermaid or Raku `-->` arrow is
  // no comment.
  // Plain text tests: a regex matching `-->` here reads, to the code scanner, as a comment filter of its own.
  if (source.includes("-->") && ["<!--", "\\*\\/", "\\]\\]>"].some((beside) => source.includes(beside))) found.push({ line, rule: "comment", pattern: source });
  let parsed;
  try { parsed = parseRegex(source, flags); } catch { return found; }
  if (nestedRepetition(parsed)) found.push({ line, rule: "nested", pattern: source });
  if (ambiguousSeparator(parsed)) found.push({ line, rule: "separator", pattern: source });
  if (trailingRun(parsed)) found.push({ line, rule: "trailing", pattern: source });
  if ((ADJACENT_ALL || files.some((file) => ADJACENT_FILES.test(file))) && adjacentRuns(parsed)) found.push({ line, rule: "adjacent", pattern: source });
  return found;
}

function check(file, text) {
  const tree = parser.parse(text);
  const found = [];
  const judge = (node, source, flags) => found.push(...shapes(node.startPosition.row + 1, source, flags, [file.split(sep).join("/")]));
  const stack = [tree.rootNode];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === "regex") {
      judge(node, node.childForFieldName("pattern")?.text ?? "", node.childForFieldName("flags")?.text ?? "");
    } else if ((node.type === "new_expression" && node.childForFieldName("constructor")?.text === "RegExp") ||
               (node.type === "call_expression" && node.childForFieldName("function")?.text === "RegExp")) {
      const args = node.childForFieldName("arguments")?.namedChildren ?? [];
      const source = literalText(args[0]);
      const flags = args[1]?.type === "string" ? cook(args[1].text.slice(1, -1)) : "";
      if (source !== null) judge(node, source, flags);
    }
    if (node.type === "call_expression") {
      const fn = node.childForFieldName("function");
      const name = fn?.type === "member_expression" ? fn.childForFieldName("property")?.text : null;
      const [pattern, replacement] = node.childForFieldName("arguments")?.namedChildren ?? [];
      if ((name === "replace" || name === "replaceAll") && pattern?.type === "regex" && replacement?.type === "string" &&
          cook(replacement.text.slice(1, -1)).startsWith("\\$") && !file.endsWith(ESCAPE_HOME) &&
          partialEscape(pattern.childForFieldName("pattern")?.text ?? "", pattern.childForFieldName("flags")?.text ?? ""))
        found.push({ line: node.startPosition.row + 1, rule: "escape", pattern: pattern.text });
    }
    for (let k = node.namedChildCount - 1; k >= 0; k--) stack.push(node.namedChild(k));
  }
  tree.delete();
  return found;
}

/** What `check` finds, in a Rust file. `constants` are those of all files. */
function checkRust(file, text, tokens, constants) {
  const { patterns, escapes, engines } = rustPatterns(tokens, constants);
  const files = [...text.matchAll(PORTED_FROM)].map((m) => m[1]);
  const found = patterns.flatMap((p) => (p.source === null ? [{ line: p.line, rule: "unread", pattern: p.written }] : shapes(p.line, p.source, p.flags, files)));
  for (const line of engines) found.push({ line, rule: "engine", pattern: "regress" });
  for (const e of escapes) if (!e.pattern || e.pattern.source === null || partialEscape(e.pattern.source, e.pattern.flags)) found.push({ line: e.line, rule: "escape", pattern: e.written });
  return RUST_HOME.test(posixFrom(CLI_ROOT, file)) ? found.filter((f) => f.rule !== "unread" && f.rule !== "engine") : found;
}

const problems = [];
let regexFiles = 0;
const report = (file, found) => {
  regexFiles++;
  const rel = posixFrom(srcDirs.length > 1 ? CLI_ROOT : srcDirs[0], file);
  for (const f of found) if (!allow.allows(`${rel}:${f.rule}:${f.pattern}`)) problems.push({ rel, ...f });
};
for (const srcDir of srcDirs)
  for (const file of walk(srcDir)) {
    const text = readFileSync(file, "utf8");
    if (/\/|RegExp/.test(text)) report(file, check(file, text));
  }
const rust = [];
for (const file of rustFiles(rustDir)) {
  const text = readFileSync(file, "utf8");
  const tokens = await rustTokens(text);
  rust.push({ file, text, tokens, path: posixFrom(rustDir, file) });
}
const constants = constantsOf(rust);
for (const { file, text, tokens } of rust) report(file, checkRust(file, text, tokens, constants));
const ADVICE = {
  escape: "a hand-rolled escape leaves other metacharacters (a backslash first): use escapeRegex (plugins/shared/path-utils.ts), in Rust js_regex::escape",
  nested: "a repeated group holds a run that can swallow a whole iteration: exponential backtracking on a failing match",
  separator: "two runs of the same characters with only optional parts between them (across iterations too): the run between two items splits at every position, polynomial on a failing match",
  trailing: "a run at the start of the pattern right before `$` is retried from every position of a long run: quadratic; scan back from the end instead",
  adjacent: "two runs of the same characters with only optional parts between them (`\\s*(?:…)?\\s*x`): when the optional part is empty they are adjacent, and a failing match splits the stretch at every position; read the whitespace once (`\\s{2,}` → one space first) or make the part between them not optional",
  comment: "an HTML comment also ends at `--!>`: write `--!?>`",
  unread: "the pattern is not in the sources where it is compiled, so no rule sees it: write it there (a literal, a const, concat!, format!)",
  engine: "patterns run through js_regex! and dynamic of native/js-regex, which this check reads",
};
// The list speaks of the whole package: beside one folder it is not asked for what it holds too much.
const unused = process.argv[2] && !process.argv[3] ? [] : allow.unused();
if (problems.length + unused.length > 0) {
  for (const p of problems) console.error(`${p.rel}:${p.line}  ${p.rule}  ${p.pattern.length > 120 ? p.pattern.slice(0, 117) + "…" : p.pattern}\n    ${ADVICE[p.rule]}\n    allow key: ${JSON.stringify(`${p.rel}:${p.rule}:${p.pattern}`)}`);
  for (const [key] of unused) console.error(`allow-list entry nothing needs any more, remove it: ${JSON.stringify(key)}`);
  console.error(`\nregex safety: ${problems.length + unused.length} problem(s)`);
  process.exit(1);
}
console.log(`regex safety: no unsafe shape (${regexFiles} files)`);
