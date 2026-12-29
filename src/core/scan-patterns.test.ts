import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CALL_NOISE, CONTROL_FLOW_KEYWORDS } from "../extractors/plugins/shared/regex-base.js";
import { REGISTERED_LANGUAGES, manifestFor, regexSpecFor } from "../extractors/registry.js";
import { REGEX_COMPLEXITY_DEFAULT } from "../extractors/shared/complexity-defaults.js";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const RUST = "../../native/file/";
/** A slash is escaped in one language and not in the other. */
const plain = (pattern: string) => pattern.replaceAll("\\/", "/");
/** The flags without `g`, which says how a pattern is used and not what it finds. */
const which = (flags: string) => [...flags].filter((flag) => flag !== "g").sort().join("");

interface Pattern { file: string; pattern: string; flags: string }

/** Every Rust file under native/file. */
const rust = readdirSync(new URL(RUST, import.meta.url), { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".rs")).map((file) => ({ file, text: read(RUST + file) }));
/** Every pattern of these files, those in their tests too. */
const patterns: Pattern[] = rust.flatMap(({ file, text }) =>
  [...text.matchAll(/js_regex!\(\s*r(#*)"([\s\S]*?)"\1\s*(?:,\s*"(\w*)"\s*)?\)/g)].map(([, , pattern, flags = ""]) => ({ file, pattern: `/${plain(pattern!)}/`, flags: which(flags) })),
);
/** The TypeScript files that something in Rust is said to be the port of. */
const ported = [...new Set(rust.flatMap(({ text }) => [...text.matchAll(/^\s*\/\/ port: (src\/[^#\s]+)#/gm)].map(([, path]) => `../../${path}`)))].sort();

/** The patterns that no TypeScript source has with the same flags. */
function strangers(): Pattern[] {
  const ours = plain(ported.map(read).join("\n"));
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
    /** `closers` behind its `end`, and the run of blanks that is one longer than what is read of it. */
    const made = [`/^${REGEX_COMPLEXITY_DEFAULT.closers.source.replace("\\bend", "")}/`, `/\\s{${Number(/= (\d+)/.exec(constant("../extractors/shared/source-lines.ts", "MAX_READ_RUN"))![1]) + 1},}/`];
    expect(strangers().map(({ pattern }) => pattern).sort()).toEqual(made.sort());
  });

  const known = ({ source, flags }: RegExp) => patterns.some((p) => p.pattern === `/${plain(source)}/` && p.flags === which(flags));

  it.each(REGISTERED_LANGUAGES.filter((language) => manifestFor(language)?.readInRust))("have every pattern of %s", (language) => {
    const spec = regexSpecFor(language)!;
    const own = [spec.functionPatterns, spec.importPatterns, spec.callPatterns ?? []].flat().map(({ pattern }) => pattern);
    expect(own.length).toBeGreaterThan(2);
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
    expect(words("file-core/src/calls.rs", "pub fn is_keyword(", "\n}\n")).toEqual(sorted(CONTROL_FLOW_KEYWORDS));
    expect(words("file-core/src/calls.rs", "fn is_noise(", "\n}\n")).toEqual(sorted(CALL_NOISE));
    expect(words("file-stylesheet/src/builtins.rs", "pub fn is_module(", "\n}\n")).toEqual(sorted(quoted(constant(SHEET, "SASS_MODULES"))));
    expect(words("file-stylesheet/src/builtins.rs", "const NAMES:", "\n];")).toEqual(sorted(quoted(constant(SHEET, "BUILTIN_FUNCTIONS"))));
  });

  it("have the same limits", () => {
    const limit = (text: string, name: string) => Number(new RegExp(`const ${name}(?:: usize)? = (\\d+);`).exec(text)![1]);
    expect(limit(read(`${RUST}file-core/src/params.rs`), "PARAM_LINES")).toBe(limit(read(BASE), "PARAM_LINES"));
    // A longer word is taken for none.
    expect(limit(read(`${RUST}file-core/src/calls.rs`), "LONGEST")).toBe(Math.max(...[...CONTROL_FLOW_KEYWORDS].map((word) => word.length)));
  });
});
