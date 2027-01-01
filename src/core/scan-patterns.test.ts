import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CALL_NOISE, CONTROL_FLOW_KEYWORDS } from "../extractors/plugins/shared/regex-base.js";
import { REGISTERED_LANGUAGES, manifestFor, pluginFor, regexSpecFor } from "../extractors/registry.js";
import type { RegexLangSpec } from "../extractors/plugins/shared/regex-base.js";
import { REGEX_COMPLEXITY_DEFAULT } from "../extractors/shared/complexity-defaults.js";
import { rustTaintSpec } from "../extractors/plugins/rust/taint.js";
import { createEmptyAnalysis } from "../types/analysis.js";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const RUST = "../../native/file/";
/** A slash is escaped in one language and not in the other. */
const plain = (pattern: string) => pattern.replaceAll("\\/", "/");
/** The flags without `g`, which says how a pattern is used and not what it finds. */
const which = (flags: string) => [...flags].filter((flag) => flag !== "g").sort().join("");

interface Pattern { file: string; pattern: string; flags: string }

/** Every Rust file under native/file. */
const rust = readdirSync(new URL(RUST, import.meta.url), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".rs")).map((file) => ({ file, text: read(RUST + file) }));
/** Every pattern of these files, those in their tests too. One that is looked for at a place (`exec_at`) is that of the TypeScript for the rest of the text, which begins with `^`. */
const patterns: Pattern[] = rust.flatMap(({ file, text }) =>
  [...text.matchAll(/js_regex!\(\s*r(#*)"([\s\S]*?)"\1\s*(?:,\s*"(\w*)"\s*)?\)(\.exec_at\()?/g)].map(([, , pattern, flags = "", at]) => ({ file, pattern: `/${at ? "^" : ""}${plain(pattern!)}/`, flags: which(flags) })),
);
/** The patterns that a file puts together of pieces with names (`JsRegex::new(&[HEAD, r"\("].concat(), "g")`), which are constants of its own or public ones. What the TypeScript has is looked for among these too; that each of them is one of its patterns is not seen here. */
const pieced: Pattern[] = rust.flatMap(({ file, text }) => {
  const constant = (name: string) => [text, ...rust.map((other) => other.text)].flatMap((from, at) => new RegExp(`${at ? "pub " : ""}const ${name}: &str = r(#*)"([\\s\\S]*?)"\\1;`).exec(from)?.[2] ?? [])[0];
  return [...text.matchAll(/JsRegex::new\(\s*&\[([^;]*?)\]\s*\.concat\(\),\s*"(\w*)",?\s*\)/g)].flatMap(([, list, flags]) => {
    const parts: (string | undefined)[] = [...list!.matchAll(/r(#*)"([\s\S]*?)"\1|\w+/g)].map(([name, , piece]) => piece ?? constant(name));
    return parts.includes(undefined) ? [] : [{ file, pattern: `/${plain(parts.join(""))}/`, flags: which(flags!) }];
  });
});
/** The TypeScript files that something in Rust is said to be the port of. */
const ported = [...new Set(rust.flatMap(({ text }) => [...text.matchAll(/^\s*\/\/ port: (src\/[^#\s]+)#/gm)].map(([, path]) => `../../${path}`)))].sort();

/** The patterns that a source makes of pieces with names (`new RegExp(String.raw`^${TABLE}`, "u")`), written out as literals. */
function composed(source: string): string[] {
  const pieces = new Map([
    ...[...source.matchAll(/^const (\w+) = String\.raw`([^`]*)`;/gm)].map(([, name, text]) => [name!, text!] as const),
    ...[...source.matchAll(/^const (\w+) =\s+\/(.+)\/\w*;/gm)].map(([, name, text]) => [`${name}.source`, text!] as const),
  ]);
  const whole = (text: string): string => text.replace(/\$\{([\w.]+)\}/g, (hole, name: string) => (pieces.has(name) ? whole(pieces.get(name)!) : hole));
  return [...source.matchAll(/new RegExp\(\s*(?:String\.raw)?`([^`]*)`,\s*"(\w*)",?\s*\)/g)].map(([, text, flags]) => `/${whole(text!)}/${flags}`);
}

/** The patterns that find the functions, the imports and the calls of a language. */
const patternsOf = (spec: RegexLangSpec): RegExp[] => [spec.functionPatterns, spec.importPatterns, spec.callPatterns ?? []].flat().map(({ pattern }) => pattern);
const readInRust = REGISTERED_LANGUAGES.filter((language) => manifestFor(language)?.readInRust);

/** The patterns that a file of Rust is searched with for what a request reaches, some of them put together: with `reqwest` in the file and without it. */
const taint = [true, false].map((usesReqwest) => rustTaintSpec([], usesReqwest, true)).flatMap(({ sanitizer, sinks }) => [sanitizer, ...sinks.map(({ callee }) => callee)]).map(String);

/** The patterns that no TypeScript source has with the same flags, nor makes for a language. */
function strangers(): Pattern[] {
  const made = readInRust.flatMap((language) => regexSpecFor(language) ?? []).flatMap(patternsOf).map(String).concat(taint);
  const ours = plain([...ported.map(read).flatMap((source) => [source, ...composed(source)]), ...made].join("\n"));
  const flagsOf = (pattern: string) => ours.split(pattern).slice(1).map((rest) => which(/^\w*/.exec(rest)![0]));
  return patterns.filter(({ pattern, flags }) => !flagsOf(pattern).includes(flags));
}

/**
 * What is read of one file is written twice, here and in native/file. A change of a pattern here is seen by
 * `scripts/ported-functions.mjs`, which has a hash of every function and of every constant. That the patterns are the
 * same ones to begin with is seen here; what Rust finds without a pattern is tested there against the pattern, which is
 * read here. A language comes in by itself: with the crate under native/file, its marks, and `readInRust`.
 */
describe("the patterns and words of what Rust reads of a file", () => {
  const BASE = "../extractors/plugins/shared/regex-base.ts";
  const SHEET = "../extractors/plugins/stylesheet/index.ts";
  const constant = (path: string, name: string) => {
    const text = read(path);
    const at = text.search(new RegExp(`^(?:export )?const ${name}\\b`, "m"));
    expect(at, name).toBeGreaterThanOrEqual(0);
    return text.slice(at, text.indexOf(";\n", at));
  };

  it("are all read", () => {
    expect(patterns).toHaveLength(rust.reduce((sum, { text }) => sum + text.split("js_regex!(").length - 1, 0));
    expect(patterns.length).toBeGreaterThan(60);
    expect(ported.length).toBeGreaterThan(10);
  });

  it("are those of the TypeScript, from the first sign to the flags", () => {
    /** `closers` behind its `end`, the run of blanks that is one longer than what is read of it, what stands for no name at all, a module and an assignment of any name, where the TypeScript looks for one, and what stands behind a name: a loader's, whose default export is read, and a field's, which is given a value. */
    const assignment = composed(read("../extractors/plugins/rust/locals.ts")).filter((pattern) => pattern.includes("${name}") && pattern.includes("<<|>>"));
    expect(assignment).toHaveLength(1);
    const loaded = /\$\{id\}([^`]*default[^`]*)`/.exec(read("../extractors/plugins/javascript/loaded-members.ts"))![1]!.replaceAll("\\\\", "\\");
    const given = /escapeRegex\(field\) \+ String\.raw`([^`]+)`/.exec(read("../extractors/plugins/javascript/descriptor-values.ts"))![1]!;
    const made = [plain(assignment[0]!).replaceAll("\\\\", "\\").replace("${name}", String.raw`(\w+)`).replace(/\/g$/, "/"), "/(?!)/", "/\\bmod\\s+(\\w+)\\s*\\{/", `/^${REGEX_COMPLEXITY_DEFAULT.closers.source.replace("\\bend", "")}/`, `/\\s{${Number(/= (\d+)/.exec(constant("../extractors/shared/source-lines.ts", "MAX_READ_RUN"))![1]) + 1},}/`, `/^${loaded}/`, `/${given}/`];
    expect(strangers().map(({ pattern }) => pattern).sort()).toEqual(made.sort());
  });

  const known = ({ source, flags }: RegExp) => [...patterns, ...pieced].some((p) => p.pattern === `/${plain(source)}/` && p.flags === which(flags));

  it.each(readInRust.filter((language) => regexSpecFor(language)))("have every pattern of %s", (language) => {
    const spec = regexSpecFor(language)!;
    const own = patternsOf(spec);
    // One without patterns is read by code of its own.
    expect(own.length > 2 || Object.keys(spec).some((key) => key.startsWith("extract"))).toBe(true);
    expect(own.filter((pattern) => !known(pattern))).toEqual([]);
  });

  it.each([
    [BASE, "CONTINUES_RE"],
    [BASE, "LIST_AFTER_NAME"],
    ["typed-receivers.ts", "TYPE_SHAPED"],
    ["type-reference-extractor.ts", "DOT_CALL"],
    ["control-flow-regex.ts", "TERNARY"],
  ])("have %s %s", (path, name) => {
    const [, source, flags] = /= \/(.+)\/(\w*)$/.exec(constant(path, name))!;
    expect(known(new RegExp(source!, flags))).toBe(true);
  });

  it("have the words that say what a filter of a route does", () => {
    const filters = [...constant("../extractors/shared/route-metadata.ts", "FILTER_VOCABULARY").matchAll(/\/(\^[^/]+\$)\//g)].map(([, source]) => new RegExp(source!));
    expect(filters.length).toBeGreaterThan(30);
    expect(filters.filter((pattern) => !known(pattern))).toEqual([]);
  });

  it("have the words that make a function complex", () => {
    expect(Object.values(REGEX_COMPLEXITY_DEFAULT).filter((pattern) => !known(pattern))).toEqual([]);
  });

  const quoted = (text: string) => [...text.replace(/\/\/.*$/gm, "").matchAll(/"([^"]*)"/g)].map(([, word]) => word!);
  const sorted = (words: Iterable<string>) => [...new Set(words)].sort();
  /** The words between two pieces of a Rust file. */
  const words = (path: string, from: string, to: string) => {
    const text = read(RUST + path);
    const at = text.indexOf(from);
    expect(at, from).toBeGreaterThanOrEqual(0);
    return sorted(quoted(text.slice(at, text.indexOf(to, at))));
  };

  it("know the same words", () => {
    expect(words("file-core/src/calls.rs", "fn is_small_keyword(", "\n}\n")).toEqual(sorted(CONTROL_FLOW_KEYWORDS));
    expect(words("file-core/src/calls.rs", "fn is_noise(", "\n}\n")).toEqual(sorted(CALL_NOISE));
    expect(words("file-stylesheet/src/builtins.rs", "pub fn is_module(", "\n}\n")).toEqual(sorted(quoted(constant(SHEET, "SASS_MODULES"))));
  });

  /** Every list of words with a mark right above it that says of which constant it is the port. */
  const lists = rust.flatMap(({ text }) =>
    [...text.matchAll(/^ *\/\/ port: (src\/\S+)#([A-Z][A-Z0-9_]*)@\w+\n(?: *(?:\/\/|#\[).*\n)* *(?:pub )?const \w+: \[&str; \d+\] = \[([\s\S]*?)\];/gm)].map(([, path, name, own]) => [name!, `../../${path}`, own!] as const),
  );
  it.each(lists)("know the words of %s", (name, path, own) => expect(sorted(quoted(own))).toEqual(sorted(quoted(constant(path, name)))));
  it("find those lists", () => expect(lists.length).toBeGreaterThan(7));

  it.each(readInRust)("say of %s what its manifest says", (language) => {
    // `("club", &kit::CLUB)` in the crate of the language, and the table of that name.
    const crate = rust.filter(({ file }) => !file.startsWith("file-core"));
    const table = crate.flatMap(({ text }) => [...text.matchAll(/\("(\w+)", &(?:\w+::)*(\w+)\)/g)]).find(([, name]) => name === language)![2]!;
    const spec = crate.map(({ text }) => new RegExp(`const ${table}: Spec = Spec \\{([\\s\\S]*?)\\.\\.Spec::NONE\\s*\\};?`).exec(text)?.[1]).find((found) => found !== undefined)!;
    const { testFilePatterns, packageRoots, folderRoleRoots } = { ...manifestFor(language), ...pluginFor(language) };
    expect([/\bnames_test\b/.test(spec), /\btest_folder_counts\b/.test(spec)]).toEqual([(testFilePatterns ?? []).length > 0, [...(packageRoots ?? []), ...(folderRoleRoots ?? [])].length > 0]);
  });

  it("put the lists of an analysis where the TypeScript has them", () => {
    const list = (name: string) => quoted(new RegExp(`pub const ${name}: [^=]*= (\\[[^\\]]*\\])`).exec(read(`${RUST}file-core/src/records.rs`))![1]!);
    const empty = Object.entries(createEmptyAnalysis("", "scss")).filter(([, value]) => Array.isArray(value)).map(([key]) => key);
    expect(empty).toEqual(["frameworks", "imports", "exports", "functions", "classes", ...list("LISTS")]);
    // What a grammar has read comes in earlier; a key that is set twice stands where the patterns set it.
    const set = [...read("regex-extractor.ts").matchAll(/^ .*\banalysis\.(\w+) = /gm)].map(([, key]) => key!);
    const further = list("FURTHER_LISTS");
    expect(set.filter((key, at) => further.includes(key) && set.lastIndexOf(key) === at)).toEqual(further);
  });

  it("have the same limits", () => {
    const limit = (text: string, name: string) => Number(new RegExp(`const ${name}(?:: usize)? = (\\d+);`).exec(text)![1]);
    expect(limit(read(`${RUST}file-core/src/params.rs`), "PARAM_LINES")).toBe(limit(read(BASE), "PARAM_LINES"));
    expect(limit(read(`${RUST}file-rust/src/params.rs`), "PARAM_LINES")).toBe(limit(read("../extractors/plugins/rust/params.ts"), "PARAM_LINES"));
    // A longer word is taken for none.
    expect(limit(read(`${RUST}file-core/src/calls.rs`), "LONGEST")).toBe(Math.max(...[...CONTROL_FLOW_KEYWORDS].map((word) => word.length)));
  });
});
