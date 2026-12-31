import { rustStaticMuts } from "./member-effects.js";
import { withStructLiteralCalls } from "../shared/struct-literals.js";
import { markRustTests } from "./inline-tests.js";
import type { FunctionInfo, PropertyInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { PARAM_LINES, parseRustParam, rustParamsAt, splitRustParams, stripRustTypeModifiers } from "./params.js";
import { collectRocketFacts } from "./rocket-mounts.js";
import { rustTestModules, RUST_TEST_MODS_FACT } from "./test-modules.js";
import { extractRustRoutes } from "./routes.js";
import { extractRustPathArgCalls } from "./request-wrappers.js";
import { markOwnServerArguments, rustDataSources } from "./own-servers.js";
import { extractRustModuleRefs } from "./module-refs.js";
import { extractRustClasses } from "./classes.js";
import { extractEventRegistrations } from "./event-dispatch.js";
import { extractRustImports } from "./imports.js";
import { extractRustLocalTypes } from "./locals.js";
import { extractRustTypeAliases } from "./type-aliases.js";
import { braceCodeHooks } from "../shared/brace-code.js";
import { RUST_LEXICON } from "./lexicon.js";
import { callChainPatterns } from "../shared/call-chains.js";
import { isLibraryTypePath, qualifiedSelfCall, qualifiedSelfLeafAt, qualifiedSelfOpen, splitQualifiedSelf } from "./qualified-self.js";

/** A turbofish `::<T, Vec<u8>>`, blanked so `x.parse::<T>(` reads as the call `x.parse(`. */
const TURBOFISH = /::<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>/g;
/** Keywords and closure-trait types that read like a call: `let (a, b)`, `match (x, y)`, `impl Fn(u8)`. */
const KEYWORD_PAREN = /\b(?:let|match|in|as|mut|ref|move|unsafe|loop|where|else|dyn|impl|Fn|FnMut|FnOnce)(?=\s*\()/g;

/**
 * Block ends counted over code only; the call scan reads code with raw and
 * multi-line strings, comments, attribute lines (`#[cfg(test)]`), keyword
 * parentheses and turbofish generics blanked.
 */
const RUST_CODE = braceCodeHooks(RUST_LEXICON, (line) => {
  if (/^\s*#!?\[/.test(line)) return " ".repeat(line.length);
  let out = line.includes("::<") ? line.replace(TURBOFISH, (t) => " ".repeat(t.length)) : line;
  out = out.replace(KEYWORD_PAREN, (k) => " ".repeat(k.length));
  return out;
});

/** A chain's head: a function, a `Type::function` / `Self::function` path — never the tail of a longer path or selector. */
const RUST_CHAIN_HEAD = String.raw`(?<![\w.:])((?:[A-Z]\w*\s*::\s*)?[A-Za-z_]\w*)`;

function parseRustReturnType(line: string, nameColumn?: number): string | null {
  // From the function's own name on: a one-line impl declares several (`fn new() -> Club {…} fn save(&self) {…}`).
  const head = nameColumn !== undefined && nameColumn >= 0 ? line.slice(nameColumn) : line;
  // The arrow right after the parameter list, else the first on the line from there.
  const m = /^[^(]*\((?:[^()]|\([^()]*\))*\)\s*->\s*([^{]+?)(?:\s+where\s|\s*\{|\s*;|\s*$)/.exec(head)
    ?? (/^[^(]*\((?:[^()]|\([^()]*\))*\)/.test(head) ? null : head.match(/->\s*([^{]+?)(?:\s+where\s|\s*\{|\s*;|\s*$)/));
  if (!m || !m[1]) return null;
  return stripRustTypeModifiers(m[1].trim());
}

/**
 * A method called on a struct literal written over lines (`ReportQuery { … }⏎.list(pool)`): the
 * baseline sees a bare `list`; it is the struct type's method (`ReportQuery.list`, receiver typed).
 */
function structLiteralReceivers(lines: string[], fns: FunctionInfo[]): FunctionInfo[] {
  for (const fn of fns) {
    for (const call of fn.calls) {
      if (call.name.includes(".") || !new RegExp(`^\\s*\\.${call.name}\\s*[(<]`).test(lines[call.line - 1] ?? "")) continue;
      let j = call.line - 2;
      while (j >= 0 && !lines[j]!.trim()) j--;
      if (j < 0 || !/^\s*\}\s*$/.test(lines[j]!)) continue;
      let depth = 0;
      for (; j >= 0; j--) {
        for (const ch of [...lines[j]!].reverse()) depth += ch === "}" ? 1 : ch === "{" ? -1 : 0;
        if (depth <= 0) break;
      }
      const type = j >= 0 ? /\b([A-Z]\w*)\s*\{\s*$/.exec(lines[j]!)?.[1] : undefined;
      if (!type) continue;
      call.name = `${type}.${call.name}`;
      call.receiverType = type;
    }
  }
  return fns;
}

/** A struct expression `Club { name }` / `league::Club { name }` constructs its struct (`shared/struct-literals.ts`). */
const RUST_LITERALS = {
  separator: "::",
  capitalized: true,
  leadWords: ["return", "=>", "break", "Some", "Ok", "Err"],
  notTypes: new Set(["Self", "Some", "None", "Ok", "Err", "Box", "Vec", "Arc", "Rc", "Option", "Result"]),
} as const;

export const rustSpec: RegexLangSpec = {
  // `mod x;` / `#[path]` / `include!` — the module tree dead-code analysis
  // walks (see module-refs.ts).
  extractPathReferences: extractRustModuleRefs,
  extractTypeAliases: extractRustTypeAliases,
  language: "rust",
  extensions: [".rs"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  referenceParam: (name) => new RegExp(`\\b${name}\\s*:\\s*&(?:'\\w+\\s+)?mut\\b`),

  functionPatterns: [
    {
      pattern: /(?:pub\s+)?(?:async\s+)?fn\s+([a-zA-Z_]\w*)\s*[<(]/,
      isExported: (line) => line.trimStart().startsWith("pub"),
      isAsync: (line) => line.includes("async "),
      // Not a commented-out function, nor one in a string.
      accept: RUST_CODE.startsInCode,
    },
  ],
  blockEnds: RUST_CODE.blockEnds,
  callSourceLines: RUST_CODE.callSourceLines,
  // Both post-passes mark tests and add struct-literal calls, never a function of their own.
  postProcessKeepsStructure: true,
  // `#[test]` functions and the helpers of a `#[cfg(test)]` module are test code (inline-tests.ts).
  postProcessFunctions: (lines, fns) => markRustTests(lines, withStructLiteralCalls(lines, structLiteralReceivers(lines, fns), RUST_LITERALS, "//"), RUST_CODE.blockEnds),
  // The methods of an `impl` block build struct literals too.
  postProcessClasses: (lines, classes) => {
    for (const cls of classes) withStructLiteralCalls(lines, cls.methods, RUST_LITERALS, "//");
    return classes;
  },

  parseParam: parseRustParam,
  extractParams: (lines, i, name) => rustParamsAt(RUST_CODE.commentFreeLines(lines), i, name),
  // For a second function on a line, whose list the hook above is not asked for.
  splitParams: splitRustParams,
  paramComments: true,
  paramLines: PARAM_LINES,
  parseReturnType: parseRustReturnType,

  /**
   * `#[derive(Deserialize)]`, `#[serde(rename = "x")]`, `#[get("/users")]` —
   * an attribute sits on its own line above the item it decorates. The
   * inner text (delimiters dropped) becomes the item's decorator; stacked
   * attributes gather nearest-last. `#![…]` inner attributes are not items'.
   */
  attributeLine: { pattern: /^\s*#\[(.*)\]\s*(?:\/\/[^\]]*)?$/ },

  /**
   * Rust qualified-call syntax — `Config::from_args()`, `<Type>::method()`.
   * The baseline `name(` matcher only sees the leaf, so cross-file calls like
   * `Config::from_args` would never link back to their definition. Capture the
   * type prefix as a dotted name so the symbol linker's Class.method strategy
   * can find it.
   */
  callPatterns: [
    {
      // `\s*` around `::`: a blanked turbofish leaves spaces there (`Vec::<u8>::new(`).
      // A module path written before the type (`crate::garage::Garage::park(`) is captured too: it binds the type.
      // An earlier capitalized segment (`Shape::Kind::f(`) stays on the path, as the ANTLR reading writes it: an
      // associated-type path, which no scope binds.
      pattern: /(?:(?<![\w:.])((?:[A-Za-z_]\w*\s*::\s*)+))?\b([A-Z]\w*)\s*::\s*([a-zA-Z_]\w*)\s*\(/g,
      // The path names the type, so a noise-named associated function (`Invoice::open`, `Club::new`) is still kept.
      buildName: (m) => {
        const path = `${(m[1] ?? "").replace(/\s+/g, "")}${m[2]}`;
        // A trait or type of the standard library (`std::error::Error::source(`) binds no project type of that name.
        if (isLibraryTypePath(path) && path.includes("::")) return { name: `${path}::${m[3]}`, leafName: m[3]!, keepNoise: true };
        return { name: `${m[2]}.${m[3]}`, leafName: m[3]!, receiverType: path };
      },
    },
    {
      // A qualified-self path (`<Club as Ranked>::rank(`, `<[u8]>::chunks(`): the trait's or the type's member, or no call.
      pattern: />\s*::\s*([a-zA-Z_]\w*)\s*\(/g,
      claimsLeafAt: qualifiedSelfLeafAt,
      buildName: (m) => {
        const line = m.input;
        const open = qualifiedSelfOpen(line, m.index);
        if (open < 0) return { name: "", leafName: "" };
        const { selfType, trait } = splitQualifiedSelf(line.slice(open + 1, m.index));
        return qualifiedSelfCall(selfType, trait, m[1]!) ?? { name: "", leafName: "" };
      },
    },
    {
      pattern: /\bSelf::([a-zA-Z_]\w*)\s*\(/g,
      buildName: (m) => ({ name: `Self.${m[1]}`, leafName: m[1]! }),
    },
    {
      // A function through a module path (`tools::wrench(`, `crate::garage::tools::spanner(`,
      // `super::load(`), named as written (module-calls.ts follows it). `self::f(` is `f`.
      pattern: /(?<![\w:.])((?:[a-z_]\w*\s*::\s*)+)([a-z_]\w*)\s*\(/g,
      buildName: (m) => {
        const path = m[1]!.replace(/\s+/g, "");
        if (path === "self::") return { name: m[2]!, leafName: m[2]! };
        // A project module's function is no stdlib noise (`util::format()`); `std::fmt::format` stays.
        return { name: `${path}${m[2]}`, leafName: m[2]!, ...(/^(?:std|core|alloc)::/.test(path) ? {} : { keepNoise: true }) };
      },
    },
    // A method on a call's result, named as the chain: `Club::new(id).register()` is `Club.new().register`.
    ...callChainPatterns(RUST_CHAIN_HEAD, (head) => head.replace(/\s*::\s*/, ".")),
  ],

  /**
   * Struct fields: `pub name: Type,` or `name: Type,`. Trailing comma
   * optional but rust-fmt always emits it. The type may carry commas of its
   * own (`HashMap<String, Vec<u8>>`) — a field is one line, so the type is
   * everything after the colon minus the trailing comma. Attributes on the
   * line above (`#[serde(rename = "x")]`) arrive through `attributeLine`.
   */
  propertyPatterns: [
    {
      pattern: /^\s+(?:pub(?:\([^)]+\))?\s+)?([a-zA-Z_]\w*)\s*:\s*(.+?),?\s*$/,
      build: (m, line): PropertyInfo | null => {
        const name = m[1]!;
        const rawType = m[2]!.trim();
        if (!rawType) return null;
        if (/[{(=;]/.test(rawType) || /^\s*(?:let|const|static)\b/.test(line)) return null;
        return {
          name,
          type: stripRustTypeModifiers(rawType),
          visibility: "public",
          isStatic: false,
          isReadonly: false,
        };
      },
    },
  ],

  classPatterns: [
    { pattern: /(?:pub\s+)?struct\s+([A-Z]\w*)/, getExtends: () => null },
    { pattern: /(?:pub\s+)?enum\s+([A-Z]\w*)/, getExtends: () => null },
    // A trait is nominal: implemented only by an `impl Trait for X` block.
    { pattern: /(?:pub\s+)?trait\s+([A-Z]\w*)/, getExtends: () => null, kind: "interface" },
  ],

  /**
   * `impl X { … }` / `impl Trait for X { … }` methods belong to X (see
   * classes.ts). Overriding `extractClasses` also makes the core drop class
   * methods — impl methods, trait signatures — from the top-level functions.
   */
  extractClasses: (lines, fns) => extractRustClasses(lines, fns, rustSpec),
  extractPackageVariables: rustStaticMuts,
  extractLocalTypes: (body, fn) => extractRustLocalTypes(body, fn.params),

  // Whole `use` declarations, multi-line and nested braces included (imports.ts).
  importPatterns: [],
  extractImports: (lines) => extractRustImports(lines),

  extractRoutes: (lines, _classes, _filePath, _fns, facts) => {
    // Read with comments blanked: a commented-out route serves nothing.
    const code = RUST_CODE.commentFreeLines(lines) as string[];
    // Rocket mounts, route functions and renames, joined across files by rocketMountResolver.
    collectRocketFacts(code, facts);
    // A `#[cfg(test)]` module registers test stubs: none inside the file, and the file a declaration loads is the resolver's.
    const tests = rustTestModules(code);
    if (tests.declared.length > 0) facts?.push({ kind: RUST_TEST_MODS_FACT, line: 1, data: { declared: tests.declared } });
    const routes = extractRustRoutes(code, facts);
    return tests.spans.length === 0 ? routes : routes.filter((r) => !tests.spans.some(([from, to]) => r.line >= from && r.line <= to));
  },
  extractMessageHandlers: (lines) => extractEventRegistrations(lines),
  extractDataSources: rustDataSources,
  // Calls handing a path to a project request wrapper (`session.api.post("/x")`), joined by core (request-wrappers.ts).
  extractPathArgCalls: (lines) => markOwnServerArguments(lines, extractRustPathArgCalls(lines)),
};
