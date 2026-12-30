import {
  Parser,
  Language as TSLanguage,
  Tree as TSTree,
  Query,
  Node as TSNodeClass,
  type Node as TSNode,
} from "web-tree-sitter";
import { readFile } from "fs/promises";
import { existsSync } from "fs";
import v8 from "v8";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";
import type { Language } from "../types/analysis.js";
import type { CaptureResult } from "../types/plugin.js";
import type { GrammarSpec, GrammarVariant } from "../types/language-plugin.js";
import { underCompileLock } from "./compile-lock.js";
import { flattenTree, isFlatTree } from "./flat-tree.js";
import { parseText, useCallStack } from "./parse-text.js";
import { useRuntime } from "./tree-cursor.js";

// Re-export tree-sitter types under our own names for use in extractors
export type { TSTree, TSNode, TSLanguage };

const require = createRequire(import.meta.url);

/** Grammar variant key, e.g. "typescript" or "tsx". Usually the language id. */
type GrammarKey = string;

/**
 * Grammar registry. Each plugin's meta declares its grammar variants
 * (`meta.grammar`); the plugin registry pushes them in here at load time.
 * Push pattern — this module is imported from plugin base classes
 * (runQuery), so it can't import the registry itself.
 */
const grammarVariants = new Map<GrammarKey, GrammarVariant>();
const languageGrammars = new Map<Language, GrammarSpec>();

/** Called by the registry while aggregating plugin metas. */
export function registerGrammar(language: Language, spec: GrammarSpec | undefined): void {
  if (!spec) return;
  languageGrammars.set(language, spec);
  for (const [key, variant] of Object.entries(spec.variants)) {
    grammarVariants.set(key, variant);
  }
}

// Promises, not values: files are analysed concurrently, and two that start
// at once must share ONE runtime init and ONE grammar load. A second
// `Parser.init` re-instantiates the WASM module under the first caller's
// grammar and parser, whose next parse then throws — the file silently fell
// back to regex extraction whenever two first parses overlapped.
let initializing: Promise<void> | null = null;
const parserCache = new Map<GrammarKey, Promise<Parser>>();
const languageCache = new Map<GrammarKey, Promise<TSLanguage>>();
const queryCache = new Map<string, Query>();

/** Resolve a file within a node_modules package */
function resolvePackageFile(pkg: string, file: string): string {
  const pkgMain = require.resolve(pkg);
  return join(dirname(pkgMain), file);
}

/**
 * Make `Node.type` cache its result on the node instance. The stock getter
 * marshals the node and crosses into WASM on every access, and extractors
 * read `.type` many times per node (long if/else chains, repeat visits via
 * the shared `children` arrays). Trees are parsed once and never edited
 * here, so a node's type is immutable and safe to cache.
 *
 * Only `type` gets this treatment: caching more getters as extra lazy
 * instance properties (tried with endIndex/endPosition) forks V8 hidden
 * classes by property-insertion order and makes every node property access
 * megamorphic — measurably slower than the WASM calls it saves.
 */
function installNodeTypeCache(): void {
  const proto = TSNodeClass.prototype as any;
  const desc = Object.getOwnPropertyDescriptor(proto, "type");
  if (!desc?.get) return;
  const origGet = desc.get;
  Object.defineProperty(proto, "type", {
    configurable: true,
    get(this: { _cachedType?: string }) {
      return (this._cachedType ??= origGet.call(this));
    },
  });
}

/** Start the runtime from an instance made here, whose exports `flattenTree` and `parseText` call directly (tree-cursor.ts, parse-text.ts). */
async function startRuntime(): Promise<void> {
  const wasmPath = resolvePackageFile("web-tree-sitter", "web-tree-sitter.wasm");
  const module = await WebAssembly.compile(await readFile(wasmPath));
  await Parser.init({
    locateFile: () => wasmPath,
    instantiateWasm: (imports: WebAssembly.Imports, started: (instance: WebAssembly.Instance, module: WebAssembly.Module) => void) => {
      const instance = new WebAssembly.Instance(module, imports);
      useRuntime(instance.exports);
      useCallStack(instance.exports);
      started(instance, module);
      return instance.exports;
    },
  });
}

/** Ensure tree-sitter WASM runtime is initialized (once, however many callers ask at once). */
function ensureInit(): Promise<void> {
  if (!initializing) {
    initializing = startRuntime().then(() => installNodeTypeCache());
    // A failed init is retried by the next caller rather than remembered.
    initializing.catch(() => { initializing = null; });
  }
  return initializing;
}

/** Languages that have tree-sitter grammars (excludes non-parseable and regex-only formats) */
export type TreeSitterLanguage = Exclude<Language, "dfm" | "swift" | "lua" | "scala" | "go" | "rust" | "ruby" | "perl" | "vb" | "sql" | "c" | "cpp" | "dart">;

/** Resolve the grammar key for a file (e.g. .tsx files use the "tsx" variant) */
function resolveGrammarKey(language: TreeSitterLanguage, filePath?: string): GrammarKey {
  const spec = languageGrammars.get(language);
  if (filePath && spec?.keyForFile) {
    return spec.keyForFile(filePath);
  }
  return language;
}

/**
 * The grammars the package carries: the build copies every variant's wasm to
 * `dist/grammars/` (scripts/copy-grammars.mjs), so an installed package needs
 * no grammar package. Running from src/ there is none: a grammar with rules of our own answers from the
 * repository's `grammars/<package>/` (scripts/build-grammar-copies.mjs), every other one from node_modules.
 */
const BUNDLED_GRAMMARS = new URL("./grammars/", import.meta.url);
const GRAMMAR_COPIES = new URL("../../grammars/", import.meta.url);

/** Find the grammar WASM file path */
function getGrammarPath(key: GrammarKey): string {
  const variant = grammarVariants.get(key);
  if (!variant) {
    throw new Error(`No tree-sitter grammar registered for "${key}"`);
  }
  const bundled = fileURLToPath(new URL(variant.wasm, BUNDLED_GRAMMARS));
  if (existsSync(bundled)) return bundled;
  const copy = fileURLToPath(new URL(`${variant.pkg}/${variant.wasm}`, GRAMMAR_COPIES));
  if (existsSync(copy)) return copy;
  const pkgJsonPath = require.resolve(`${variant.pkg}/package.json`);
  return join(dirname(pkgJsonPath), variant.wasm);
}

/** The one parser of a grammar. Exported for the tests of `parseText`: everything else reads with `parseSource` or `getGrammarParser`. */
export function getParserForKey(key: GrammarKey): Promise<Parser> {
  let parser = parserCache.get(key);
  if (!parser) {
    parser = getLanguageForKey(key).then((lang) => {
      const p = new Parser();
      p.setLanguage(lang);
      return p;
    });
    parserCache.set(key, parser);
    parser.catch(() => parserCache.delete(key));
  }
  return parser;
}

/**
 * A grammar whose largest function body is bigger than this is compiled to stay on V8's baseline tier
 * (`compileBaselineOnly`). A grammar's lexer is ONE function — a state machine over every token of the
 * language — and V8's optimizing compiler needs memory far out of proportion to such a body: on V8 13.6,
 * 0.7 GB for a 160 KB lexer, 3 GB for a 330 KB one, 3.5 GB for a 360 KB one, for half a second, in every
 * process. Liftoff charges a loop's whole body to the tier-up budget on each turn, and a lexer turns its
 * loop once per character, so that compile came within the first line of the first file: analyzing one
 * four-line file peaked at 3.5 GB, and each worker that met one paid it again. Bodies of 80 to 145 KB
 * took 200 to 600 MB each, and several workers compile at once.
 *
 * The baseline code is slower. Parsing alone took up to 19 % longer with the lexers of 80 to 145 KB, and
 * reading a file of such a language up to 4 % longer (Elixir 3 to 7 %, OCaml 6 to 9 %); reading a whole
 * repository with many such files took at most 3 % longer. Those over the limit: Swift, Julia, Bash,
 * Scala, OCaml, Kotlin, F#, Objective-C, Elixir. The largest bodies below it are C# (55 KB) and Ruby
 * (54 KB), whose compiles take about 100 MB, and those grammars tier up.
 */
export const BASELINE_ONLY_BODY_BYTES = 60_000;

/** Grammar keys loaded to stay on the baseline tier. */
const baselineOnly = new Set<GrammarKey>();

/** Whether a grammar was loaded to stay on V8's baseline tier (`BASELINE_ONLY_BODY_BYTES`). */
export function isBaselineOnlyGrammar(key: string): boolean {
  return baselineOnly.has(key);
}

/** The size in bytes of the largest function body in a WebAssembly binary's code section; 0 when there is none or it cannot be read. */
export function largestFunctionBody(bytes: Uint8Array): number {
  let pos = 8; // magic + version
  const u32 = (): number => {
    let result = 0;
    let scale = 1;
    let byte: number;
    do {
      if (pos >= bytes.length) throw new RangeError("truncated WebAssembly binary");
      byte = bytes[pos++];
      result += (byte & 0x7f) * scale;
      scale *= 128;
    } while (byte & 0x80);
    return result;
  };
  try {
    while (pos < bytes.length) {
      const id = bytes[pos++];
      const end = u32() + pos;
      if (id === 10) {
        let largest = 0;
        for (let n = u32(); n > 0; n--) {
          const body = u32();
          largest = Math.max(largest, body);
          pos += body;
        }
        return largest;
      }
      pos = end;
    }
  } catch {
    // Unreadable: compiled like any other grammar.
  }
  return 0;
}

/** Whether the process was started with its own WebAssembly tiering flags, which grammar loading then leaves alone. */
function wasmTieringGivenByUser(): boolean {
  return [...process.execArgv, process.env.NODE_OPTIONS ?? ""].some((a) => /wasm-tier-up-filter|wasm-lazy-compilation|liftoff/.test(a));
}

/**
 * Compile a grammar so that none of its functions is ever tiered up. Liftoff leaves the tier-up checks
 * out of a function it compiles while `--wasm-tier-up-filter` names another function, and with lazy
 * compilation off it compiles every function of the module now — so both flags hold for this one
 * synchronous compile and nothing else (no JavaScript runs in between), and are put back after it. The
 * runtime and the other grammars keep tiering up; a parse reads the same tree on either tier. The flags
 * are process-wide, so one thread at a time compiles this way (`underCompileLock`). A worker thread that
 * compiles another function in the same few milliseconds leaves it on the baseline tier too — slower,
 * never different.
 */
export function compileBaselineOnly(bytes: Uint8Array<ArrayBuffer>): WebAssembly.Module {
  return underCompileLock(
    () => {
      v8.setFlagsFromString("--no-wasm-lazy-compilation");
      v8.setFlagsFromString("--wasm-tier-up-filter=2147483647");
      return new WebAssembly.Module(bytes);
    },
    () => {
      v8.setFlagsFromString("--wasm-tier-up-filter=-1");
      v8.setFlagsFromString("--wasm-lazy-compilation");
    },
  );
}

/** Load a grammar's WebAssembly; one with an outsized function stays on the baseline tier. */
async function loadGrammar(key: GrammarKey): Promise<TSLanguage> {
  const bytes = await readFile(getGrammarPath(key));
  if (largestFunctionBody(bytes) > BASELINE_ONLY_BODY_BYTES && !wasmTieringGivenByUser()) {
    const language = TSLanguage.loadSync(compileBaselineOnly(bytes));
    baselineOnly.add(key);
    return language;
  }
  return TSLanguage.load(bytes);
}

/** Get or load a language grammar */
function getLanguageForKey(key: GrammarKey): Promise<TSLanguage> {
  let lang = languageCache.get(key);
  if (!lang) {
    lang = ensureInit().then(() => loadGrammar(key));
    languageCache.set(key, lang);
    lang.catch(() => languageCache.delete(key));
  }
  return lang;
}

/**
 * What reads a text with a grammar registered by key (null where the parser gives up) — for a regex language's
 * tree-sitter front end (`meta.treeSitter`), whose language stays off the tree-sitter path, so it has no
 * `TreeSitterLanguage` to be asked for by. The tree is the WebAssembly one: see `readableTree`.
 */
export async function getGrammarParser(key: string): Promise<(text: string) => TSTree | null> {
  const parser = await getParserForKey(key);
  return (text) => parseText(parser, text);
}

/** Public API: get language grammar */
export async function getLanguage(language: TreeSitterLanguage): Promise<TSLanguage> {
  return getLanguageForKey(language);
}

/**
 * The languages whose extractors read a flat copy of the tree : each joined once its corpus output was
 * byte-identical with and without the copy.
 */
const FLAT_TREE_LANGUAGES: ReadonlySet<string> = new Set([
  "csharp", "java", "javascript", "kotlin", "php", "python", "typescript",
  "fsharp", "bash", "r", "julia", "zig", "ocaml", "pascal",
]);

/** The grammars of the regex languages (their tree-sitter front ends and taint readers) that read a flat copy too. */
const FLAT_GRAMMAR_KEYS: ReadonlySet<string> = new Set(["swift", "dart", "elixir", "scala", "objc", "haskell", "go", "rust", "ruby"]);

/**
 * A tree a grammar parser (`getGrammarParser`: a regex language's tree-sitter front end or taint reader) returned,
 * as a flat copy when the grammar is one of `FLAT_GRAMMAR_KEYS`; the WebAssembly tree is freed at once. Otherwise
 * the tree itself, which the caller frees.
 */
export function readableTree(tree: TSTree, sourceText: string, grammar: string): TSTree {
  if (!FLAT_GRAMMAR_KEYS.has(grammar)) return tree;
  try {
    return flattenTree(tree, sourceText) as unknown as TSTree;
  } finally {
    tree.delete();
  }
}

/**
 * Parse source into the WebAssembly tree itself, never a flat copy: what a query runs on and what the flat copy is
 * made from.
 */
export async function parseWebAssemblyTree(sourceText: string, language: TreeSitterLanguage, filePath?: string): Promise<TSTree> {
  const key = resolveGrammarKey(language, filePath);
  const parser = await getParserForKey(key);
  const tree = parseText(parser, sourceText);
  if (!tree) throw new Error(`Failed to parse source as ${language}`);
  // The default rootNode getter unmarshals a fresh Node (and thus a fresh
  // subtree) on every access, so each extractor re-creates every node it
  // visits. Pin one shared root so the per-node `children` caches are
  // reused across all extractors that walk this tree.
  Object.defineProperty(tree, "rootNode", { value: tree.rootNode, configurable: true });
  return tree;
}

/** Parse source code into a tree-sitter tree (a flat copy of it for the languages of `FLAT_TREE_LANGUAGES`). */
export async function parseSource(
  sourceText: string,
  language: TreeSitterLanguage,
  filePath?: string,
): Promise<TSTree> {
  const tree = await parseWebAssemblyTree(sourceText, language, filePath);
  if (FLAT_TREE_LANGUAGES.has(language)) {
    // One cursor walk into arrays; every later read is a lookup, and the WebAssembly tree is freed at once.
    try {
      return flattenTree(tree, sourceText) as unknown as TSTree;
    } finally {
      tree.delete();
    }
  }
  return tree;
}

/** Run a tree-sitter S-expression query and return captures.
 *  Queries are cached by language+querySource to avoid recompilation. */
export async function runQuery(
  tree: TSTree,
  language: TreeSitterLanguage,
  querySource: string,
): Promise<Map<string, CaptureResult[]>> {
  // A flat copy has no WebAssembly tree to query: read the text again (a rare path — no extractor queries).
  const reparsed = isFlatTree(tree) ? await parseWebAssemblyTree(tree.source, language) : null;
  try {
    return await runQueryOn(reparsed ?? tree, language, querySource);
  } finally {
    reparsed?.delete();
  }
}

async function runQueryOn(
  tree: TSTree,
  language: TreeSitterLanguage,
  querySource: string,
): Promise<Map<string, CaptureResult[]>> {
  const cacheKey = `${language}:${querySource}`;
  let query = queryCache.get(cacheKey);
  if (!query) {
    const lang = await getLanguage(language);
    query = new Query(lang, querySource);
    queryCache.set(cacheKey, query);
  }

  const matches = query.matches(tree.rootNode);
  const results = new Map<string, CaptureResult[]>();

  for (const match of matches) {
    for (const capture of match.captures) {
      const name = capture.name;
      const entry: CaptureResult = {
        name,
        text: capture.node.text,
        startRow: capture.node.startPosition.row,
        startCol: capture.node.startPosition.column,
        endRow: capture.node.endPosition.row,
        endCol: capture.node.endPosition.column,
      };

      const list = results.get(name) ?? [];
      list.push(entry);
      results.set(name, list);
    }
  }

  return results;
}

/** Clear the query cache (useful for testing or freeing memory). */
export function clearQueryCache(): void {
  for (const query of queryCache.values()) {
    query.delete();
  }
  queryCache.clear();
}

/** Parse a file from disk */
export async function parseFile(
  filePath: string,
  language: TreeSitterLanguage,
): Promise<{ tree: TSTree; sourceText: string }> {
  const sourceText = await readFile(filePath, "utf-8");
  const tree = await parseSource(sourceText, language);
  return { tree, sourceText };
}
