import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { extendRegexControlFlow } from "../../shared/control-flow-defaults.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { rocketMountResolver } from "./rocket-mounts.js";
import { rustNestResolver } from "./nest-resolver.js";
import { rustTestModuleResolver } from "./test-modules.js";
import { rustSpec } from "./index.js";
import { cargoPackages } from "./packages.js";
import { RUST_WORDS } from "./control-flow.js";
import { rustManifest } from "./manifest.js";
import { RustEntityExtractor } from "./entities.js";
import { rustRequestSchema } from "./request-schema.js";
import { rustReachability } from "./reachability.js";
import { AfDispatchResolver } from "./event-dispatch.js";
import { splitLines } from "../../shared/source-lines.js";
import { extractRustEmbeddedFiles } from "./embedded-files.js";
import { blankRustCodeStrings, rustPathHeads } from "./source.js";
import { rustDataSources } from "./own-servers.js";
import { promoteModuleCalls } from "./module-calls.js";
import { addRustUrlTemplates } from "./url-helpers.js";
import { rustTaint, withoutRawBorrows } from "./taint.js";
import { RUST_SECURITY_RULES } from "./security-rules.js";

const RUST_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "i8", "i16", "i32", "i64", "i128", "isize",
  "u8", "u16", "u32", "u64", "u128", "usize",
  "f32", "f64", "bool", "char", "str",
  "String", "Vec", "Box", "Rc", "Arc", "Cell", "RefCell", "Mutex", "RwLock",
  "Option", "Result", "Some", "None", "Ok", "Err",
  "HashMap", "BTreeMap", "HashSet", "BTreeSet",
  "Iterator", "IntoIterator", "Future",
  "Send", "Sync", "Sized", "Copy", "Clone", "Debug", "Display",
  "dyn", "impl",
]);

export const rustMeta: LanguagePluginMeta = {
  // Rust: `loop`/`match`/`if let` are covered by the brace defaults; what it
  // adds is `?` as an exit and the lifetime tick, which is not a string quote.
  // A `match` stands behind an assignment as often as alone, and its arms are `pattern if guard => expression,`.
  regexControlFlow: extendRegexControlFlow(
    [{ match: /^(?:let\b.*?|[\w.[\]*]+\s*[-+*/%&|^]?)=\s*match\b\s*\(?\s*(.*?)\s*\)?\s*\{?\s*$/, type: "switch_statement" }],
    { quotes: ['"'], characterLiterals: true, case: /^(.*?)=>(.*)$/, labelsOverLines: true, fallthrough: false, expressions: RUST_WORDS },
  ),
  ...rustManifest,
  regexSpec: rustSpec,
  securityRules: RUST_SECURITY_RULES,
  // Functions and calls read by tree-sitter-rust inside a WebAssembly module (native/rust-reader, tree-sitter.ts) while the
  // `tree-sitter:rust` feature is on; a file it reads with a syntax error keeps the line patterns, or goes to the
  // grammars-v4 Rust grammar where the `antlr:rust` feature is switched on (antlr.ts).
  treeSitter: { grammar: "rust", load: () => import("./tree-sitter.js").then((m) => m.readRustTreeSitter) },
  antlr: { grammar: "rust", load: () => import("./antlr.js").then((m) => m.readRust) },
  // Request input followed to a sink in an axum, actix-web or rocket handler, on a tree-sitter-rust parse of files that name the framework (taint.ts).
  regexTaint: { gate: /\b(?:axum|actix_web|rocket|poem)\b/, taint: rustTaint, parsed: withoutRawBorrows },
  routeResolvers: [rustTestModuleResolver, rocketMountResolver, rustNestResolver],
  // Multi-line strings, and one-line strings declaring a Rust item, are blanked so
  // their code-shaped text is not read as functions; the data sources (SQL in
  // `r#"…"#`, URLs) come from the raw source.
  preprocess(rawSource) {
    const sourceText = blankRustCodeStrings(rawSource);
    const blanked = sourceText !== rawSource;
    return {
      sourceText,
      language: "rust",
      postExtract(analysis, raw) {
        promoteModuleCalls(analysis, splitLines(sourceText));
        addRustUrlTemplates(analysis, splitLines(raw));
        if (blanked) analysis.dataSources = rustDataSources(splitLines(raw));
        const refs = rustPathHeads(sourceText, analysis.imports);
        if (refs.length > 0) analysis.packageReferences = refs;
        const embedded = extractRustEmbeddedFiles(raw);
        if (embedded.length > 0) analysis.filePathReads = embedded;
      },
    };
  },
  // lib-dispatch: a Flutter call of a generated event class runs the Rust handler (event-dispatch.ts).
  dispatchResolvers: [new AfDispatchResolver()],
  dispatchLanguages: ["dart"],
  builtinTypes: RUST_BUILTINS,
  // Auto-deref: `self.repo.find()` on a `repo: Arc<dyn UserRepo>` calls the
  // trait's `find`. `RefCell`/`Mutex` are not listed — their calls go through
  // `.borrow()` / `.lock()` first.
  // What a lock hands out (`MutexGuard<'_, Club>`) derefs the same way.
  transparentTypeWrappers: ["Arc", "Box", "Rc", "Cow", "RefCell", "Mutex", "RwLock", "MutexGuard", "OwnedMutexGuard", "RwLockReadGuard", "RwLockWriteGuard", "Ref", "RefMut"],
  // `Option<Arc<AuditLog>>` is an `AuditLog` once `if let Some(x)` or `.unwrap()` binds it: no library receiver.
  peeledTypeWrappers: ["Option", "Result"],
  knownPackages: cargoPackages,
  entities: new RustEntityExtractor(),
  requestSchema: rustRequestSchema,
  reachability: rustReachability,
  complexity: {
    branchNodes: new Set([
      "if_expression", "while_expression", "for_expression", "loop_expression",
      "match_arm", "if_let_expression",
    ]),
    logicalOps: new Set(["&&", "||"]),
  },
  // Call node types for when a tree-sitter grammar is wired up.
  calls: { callNodeTypes: new Set(["call_expression", "macro_invocation"]) },
};
