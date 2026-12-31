import type { FunctionInfo, ClassInfo, CallInfo, RouteFact, ImportInfo, ExportInfo, ParamInfo, PropertyInfo, RouteInfo, RouteParamInfo, RouteResponseInfo, ScreenInfo, DataSourceInfo, EntityRelation, Language, SubComponentInfo, InteractiveElementInfo, DiBinding, EntryPointInfo, HttpClientRegistration, PathArgCall, TypeAliasInfo, NamespaceAliasInfo, MacroInfo, FileAnalysis, UiComponentInfo } from "../../../types/analysis.js";

import { holdBareNoiseCall, holdNoiseCall, noteFoldedCall, stateNearerReceiver } from "../../shared/call-graph.js";
import { escapeRegex } from "./path-utils.js";
import { blankStringAwareComments } from "./text-scan.js";
import { markStores, referenceParams } from "./value-flow-live.js";
import type { NearerReceiver, ParsedFunctionSpan, ParsedStructure } from "../../../types/language-plugin.js";
import { splitTopLevel as splitTopLevelWith } from "../../shared/split-top-level.js";

/**
 * Shared regex-based extraction framework for languages without tree-sitter support.
 * Each language plugin implements a RegexLangSpec and uses the helpers here.
 */

export interface FnPattern {
  pattern: RegExp;
  isExported?: (line: string, name: string) => boolean;
  /** The declaration's visibility where the line states one (`FunctionInfo.visibility`); absent or `undefined`: not stated. */
  visibility?: (line: string, name: string) => FunctionInfo["visibility"] | undefined;
  /** `lines`/`i` let a signature wrapped over several lines say so after its parameter list. */
  isAsync?: (line: string, lines?: readonly string[], i?: number) => boolean;
  /**
   * A check on the surrounding lines a one-line pattern cannot make — a
   * signature wrapped over several lines is a definition only when a body,
   * not a `;`, follows it. Absent: the line match decides.
   */
  accept?: (lines: readonly string[], i: number) => boolean;
  /**
   * The name may spell another language's control-flow keyword — Ruby's
   * `def self.for(x)`, where the `def` already says it is a method.
   */
  keywordNames?: boolean;
  /**
   * The name the declaration goes by when group 1 is not one — a VB
   * `Operator +(a As Score, b As Score)` is `op_Addition`, the name the
   * compiler gives it. Group 1 still locates the parameter list.
   */
  rename?: (written: string, line: string) => string;
}

export interface ClsPattern {
  pattern: RegExp;
  getExtends?: (line: string) => string | null;
  /** Interfaces/protocols/traits the declaration line names as implemented. */
  getImplements?: (line: string) => string[];
  /**
   * What the pattern declares: an `interface` (Go interface, Swift protocol,
   * Scala trait, Rust trait, VB `Interface`) seeds the linker's
   * interface→implementation map. Omitted for ordinary classes.
   */
  kind?: ClassInfo["kind"];
}

export interface ImpPattern {
  pattern: RegExp;
  getSource: (m: RegExpMatchArray) => string;
  getSpecifiers?: (m: RegExpMatchArray) => string[];
  /** The file stem of an include that binds no name (`ImportInfo.includeStem`). */
  getIncludeStem?: (m: RegExpMatchArray) => string | undefined;
  /** Local name → the name the module declares, for the specifiers bound under another name (`ImportInfo.aliases`). */
  getAliases?: (m: RegExpMatchArray) => Record<string, string> | undefined;
  /** The members of a type the import brings into bare scope (`ImportInfo.inScope`: Scala `import util.Fmt._`). */
  getInScope?: (m: RegExpMatchArray) => ImportInfo["inScope"] | undefined;
  /** Whether the import is a wildcard of its source (`ImportInfo.glob`: Groovy `import static a.Fmt.*`). */
  isGlob?: (m: RegExpMatchArray) => boolean;
}

/**
 * How a block ends. `indent`: with its last line indented deeper than its head (`indentBlockEnd`). `indent-to-dedent`: right
 * before the next line that is no deeper (`dedentLine`), the blank lines above that one included, for a language whose clauses
 * the parser folds into one function while the patterns keep each as a member too: a last clause that ends where the
 * folded function does would read as a function nested in it.
 */
export type BlockStyle = "brace" | "indent" | "indent-to-dedent" | "keyword-end";

/** Open/close keywords for the `keyword-end` block style (e.g. VB `Sub`/`End Sub`). */
export interface KeywordEndConfig {
  /** Regex capturing the opening keyword (group 1). Must start with `^\s*`. */
  openRe: RegExp;
  /** Regex capturing the closing keyword (group 1). Must start with `^\s*`. */
  endRe: RegExp;
  /**
   * A line that starts the other arm of a conditional-compile block (VB `#Else`, `#ElseIf x Then`). Where the next code
   * line repeats a header of the scanned block's kind, the scanned header is alone in its arm: only one arm is
   * compiled, the two headers share the one body that follows the block, and the block ends before the line.
   */
  alternativeArmRe?: RegExp;
  /** A header line that also closes its block, closing keyword in group 1 (VB `Class Foo : Inherits Bar : End Class`). */
  closedOnLineRe?: RegExp;
  /** The keyword of an anonymous procedure whose header starts on line `i` (0-based) and whose body, below it, ends like a named one's (VB `squad.ForEach(Sub(p)`). */
  lambdaOpens?: (lines: readonly string[], i: number) => string | undefined;
}

/** The text after the line being read, from its line break on, up to `max` characters; empty at the end of the text. */
export type FollowingText = (max: number) => string;

/** Additional call patterns beyond the baseline `name(` matcher. */
export interface CallPattern {
  /** A regex with capture groups — the resolver turns them into a qualified call name. */
  pattern: RegExp;
  /**
   * Build the qualified call name (e.g. `this.service.method`) from the regex
   * match. `receiverType`/`receiverQualifier` say what a service-locator
   * receiver chained into the call evaluates to (`getIt<Repo>().find()`) —
   * see `CallInfo.receiverType`; `key` is the name the call dispatches by
   * (`CallInfo.key`: a template `render :edit` selects). The pattern runs on the line with string
   * contents blanked; `rawLine` is the original (same columns), for a key
   * written as a string (`resolve(Repo.self, name: "mem")`), and `following` the text after it, for an argument list
   * that goes on past the line.
   */
  buildName: (m: RegExpExecArray, rawLine?: string, following?: FollowingText) => ReceiverFacts & { name: string; leafName: string; /** Where the call's name starts in the match, when it is not at its start (the `new` of `new Club(`): the call's column. */ nameAt?: number; key?: string };
  /**
   * Skip a line that continues the statement above it: the previous line
   * (strings blanked, comment dropped) matches this. For a pattern anchored
   * at a statement's start — VB's parenthesis-less `ProcessOrders conn` —
   * which a continuation line (`   b Then`) would otherwise satisfy.
   */
  notAfter?: RegExp;
  /**
   * The language's patterns state every call form, so the baseline `name(`
   * matcher is not run. For a language where `name(` is mostly NOT a call —
   * PowerShell, whose `Write-Output (Get-Date)` reads to the baseline as a
   * call of `Output`, and whose `-Value (…)` / `[Parameter(…)]` / `param(`
   * call nothing.
   */
  replacesBaseline?: boolean;
  /**
   * Whether a bare `name(` the baseline matched at `at` is part of what this pattern reads (Rust's qualified-self path
   * `<Club as Ranked>::rank(` names its leaf itself), so the baseline does not record it.
   */
  claimsLeafAt?: (line: string, at: number) => boolean;
  /**
   * What a call the baseline `name(` / `obj.method(` matcher reads passes (`CallInfo.argCount` / `argKinds`): `from` is the
   * offset in `rawLine` just after the `(`, `following` the text after the line; null states nothing. Asked once per
   * baseline call, so it reads a bounded span.
   */
  baselineArguments?: (rawLine: string, from: number, following?: FollowingText) => CallArguments | null;
  /**
   * What any call the scan reads passes, where the pattern or `baselineArguments` states nothing: `lines` are the scan's own,
   * the call's `(` ends at column `from` of line `row`, and its list may close on a later line. Null states nothing.
   * `before`, given for a bare name the baseline read, is the end of the text before the name: behind a receiver the scan
   * could not read (`.kick(` opening a line, `rows[i]->kick(`), what the call passes would pick, for certain, an overload of
   * a namesake, so the language states nothing there.
   */
  argumentsAt?: (lines: readonly string[], row: number, from: number, before?: string) => CallArguments | null;
  /**
   * The language names what a member is called on: a name behind a `.` whose receiver no pattern can tell (`self.0.shoot(`,
   * `open()?.lift(`) is never read as the call of a function. Lines that a `.` joins (`club.squad()⏎.train(3)`, Go's
   * `store.⏎Rank(1)`) are read as one, and this pattern also finds what lies inside of an earlier match. `literals`: before
   * the `.` may stand a struct literal, which names the type (`Kit { size: 3 }.wash(` is `Kit.wash`).
   */
  memberCalls?: { literals?: true };
}

/** Additional property detector for class bodies. */
export interface PropertyPattern {
  pattern: RegExp;
  build: (m: RegExpMatchArray, line: string) => PropertyInfo | null;
}

/**
 * How a language spells an attribute that sits on its OWN line above the
 * declaration it decorates — Rust `#[serde(rename = "x")]`, VB `<Required>`,
 * Swift `@Field(key: "x")`, Scala `@JsonProperty("x")`. Stacked lines are
 * gathered (nearest last) and attached as the declaration's `decorators`,
 * for functions, classes and properties alike, with the leading marker kept
 * as written minus the outer delimiters (`serde(rename = "x")`, `Required`,
 * `Field(key: "x")`).
 */
export interface AttributeLineSpec {
  /** Matches a whole attribute line; group 1 is the attribute text to keep. */
  pattern: RegExp;
}

/** Language-specific parameter parser. */
export type ParamParser = (paramText: string) => ParamInfo | null;

export interface RegexLangSpec {
  language: Language;
  /** File extensions (with leading dot) this spec claims, e.g. [".go"]. */
  extensions: string[];
  functionPatterns: FnPattern[];
  classPatterns: ClsPattern[];
  importPatterns: ImpPattern[];
  /**
   * Replaces the per-line `importPatterns` pass when where an import may
   * appear is structural — Go's `import ( … )` block, whose entries are bare
   * or aliased string lines that look like any other string line.
   */
  extractImports?: (lines: string[]) => ImportInfo[];
  /**
   * Re-exports a file's directives declare (Dart `export 'src/club.dart';` — a barrel): rows of kind `re-export`
   * (`name` `*` or a shown name, with the `source`), appended to the exports derived from the file's own declarations.
   */
  extractReExports?: (lines: string[]) => ExportInfo[];
  /** @deprecated prefer `blockStyle` */
  indentBased?: boolean;
  /** How to find the end of a block. Default is "brace". */
  blockStyle?: BlockStyle;
  /** Required when `blockStyle === "keyword-end"`. */
  keywordEnd?: KeywordEndConfig;
  /**
   * Where the file's blocks end, read by the language itself: 0-based start
   * line → 1-based line of the block's last line. For a language neither braces
   * nor indentation delimit reliably — Ruby's method-level `rescue` sits at the
   * `def`'s indentation, a heredoc body may start at column 0. A start it does
   * not list falls back to `blockStyle`. Called once per declaration, so memoize.
   */
  blockEnds?: (lines: readonly string[]) => ReadonlyMap<number, number>;
  /**
   * The file's lines as the call scan should read them: the same lines, with
   * text that is no code blanked — heredoc bodies, word-array literals, block
   * comments, whose words would otherwise read as calls. Plain quoted strings
   * may stay (the scan blanks them itself and hands patterns the raw text).
   * Called once per declaration, so memoize.
   */
  callSourceLines?: (lines: readonly string[]) => readonly string[];
  /**
   * What declares, inside of a body, a function or a type of its own (Rust's nested `fn`, Go's `type Keeper interface`): that
   * item, up to its own `}` or `;`, is no part of the calls of the body around it. `starts` (a global pattern) finds it in
   * `lines`, the file's lines without comments and strings.
   */
  ownBlocks?: { starts: RegExp; lines: (lines: readonly string[]) => readonly string[] };
  /**
   * The lines the file's declarations and the ends of their blocks are read from: the same lines, each as long, where a
   * line of text that starts like a declaration is no longer one (`<li>Class schedule` in a VB string of several lines).
   */
  declarationLines?: (lines: string[]) => string[];
  /**
   * The lines `classPatterns` are matched on, each as long as its source line: strings and comments blanked, so the class a
   * comment or a string names (`object Note { // the class Helper is gone`) is not read for the one the line declares.
   */
  classSourceLines?: (lines: readonly string[]) => readonly string[];
  lineCommentPrefixes: string[]; // e.g. ["//", "#", "--"]
  /** A parameter list may hold `//` and block comments (C family, Swift): they are not part of a parameter's type or name. */
  paramComments?: true;
  /** The most lines a wrapped parameter list is read over (12 where unset). A language whose empty list refuses a call's arguments states one no list reaches. */
  paramLines?: number;
  /** Cuts a parameter list at its commas, where `splitBracketedArgs` would misread the language (a Rust lifetime's `'` opens no string). */
  splitParams?: (list: string) => string[];
  /**
   * The language writes a member call without a receiver (Swift, Dart, Scala, Ruby): a bare call named like stdlib noise
   * (`delete(…)`, `format(…)`) states `CallInfo.bareSelf`, and reads as the enclosing type's own method when it declares one.
   */
  bareCallsAreSelf?: boolean;
  /**
   * The language's keywords are written in one case and its names are not bound by them (Go, Dart): a call of a name that
   * only differs from a keyword in case (`With(opts)`, `Not(x)`, `Or(x)`) is recorded. Absent: keywords match in any case
   * (VB `If (x)`), which drops such a call.
   */
  keywordsCaseSensitive?: boolean;
  /**
   * Branch keywords and logical operators for the regex-path complexity count
   * (core/complexity-regex.ts). Omitted: the shared C-family + script table.
   */
  complexity?: { branches: RegExp; logicalOps?: RegExp; closers?: RegExp };
  /**
   * Compile-time conditionals (the C preprocessor's `#if`/`#elif`/`#else`): of
   * their arms only one is ever compiled, so the complexity count takes the arm
   * with the most decisions instead of their sum, and reads no directive line.
   * Every block of the file, nested ones as their own entries; 0-based line
   * indexes, an arm's span excluding its directive lines. An arm no compiler
   * takes (`#if 0`) is left out of `arms`.
   */
  conditionalBlocks?: (lines: readonly string[]) => readonly ConditionalBlock[];
  /**
   * The file's own statements run (a script): calls on lines outside every
   * function and class become the `<setup>` pseudo-function, as module-level
   * calls do on the tree-sitter path. `true` for every file of the language,
   * a RegExp for the files whose path matches (VB: only `.vbs` scripts).
   * `"parsed"`: only what a parser front end reports as `topLevelCalls` (never the
   * line scan, never data access) — C's function tables, whose entries are
   * references the file's `<setup>` hands on.
   */
  topLevelCalls?: boolean | RegExp | "parsed";
  /**
   * Also run top-level code as `<setup>` in a file that declares no class, module or similar type and no route (a plain
   * script beside the path-matched ones `topLevelCalls` names): a file that defines types keeps its statements out,
   * and a route file's blocks (`get "/x" do`) are the routes' own.
   */
  topLevelCallsInTypelessFiles?: boolean;
  /** Paths `topLevelCallsInTypelessFiles` leaves out: tests and framework configuration run by something else, not scripts. */
  typelessSetupExcluded?: RegExp;
  /**
   * Top-level blocks that run LATER, not when the script loads — a route's
   * `do` block, a registered callback (1-based, inclusive line spans).
   * `<setup>` leaves their calls out, as the tree-sitter path leaves out a
   * closure at module level; a route carries them as its own `calls`.
   */
  deferredBlocks?: (lines: string[]) => Array<[number, number]>;
  /** Extra call patterns (e.g. PHP `$this->x->y`, Python `self.x.y`). */
  callPatterns?: CallPattern[];
  /**
   * Calls a parser front end does not see as calls — a declaration whose initializer constructs (`Rank::Iterator it(2);`).
   * The patterns read them in a parsed function's lines and add those the parse did not name on that line; without a
   * front end `callPatterns` already carries them.
   */
  declarationCallPatterns?: CallPattern[];
  /** Extra property detectors (e.g. PHP `$name`, VB `As Type`). */
  propertyPatterns?: PropertyPattern[];
  /** Parse a single param "token" (e.g. `String $name`, `name: Type`, `users As UserService`). */
  parseParam?: ParamParser;
  /**
   * Column where a declaration line's own body starts, when the language opens
   * a one-line body other than with `{`, `=>` or `=` ({@link inlineBodyColumn}):
   * Ruby's `def x; y; end` and `def f(a) g(a) end`. -1 when the line opens none.
   */
  inlineBodyColumn?: (line: string, from: number) => number;
  /**
   * A brace class written on one line (`struct Base { First actions; void Work() {} };`) holds its members on the
   * header line, one declaration at a time: the line is cut into member declarations at its top-level `;` and
   * `}` before the function and property patterns read them, so a field in front of a method no longer hides it.
   */
  splitHeaderLineMembers?: boolean;
  /** Pull the declared return type from a function-declaration line. Languages
   *  like Go (`func foo() Type`), Rust (`fn foo() -> Type`), or VB
   *  (`Function Foo() As Type`) need to override the default (null).
   *  `nameColumn` is where the function's name starts on the line, for a line
   *  declaring several (`impl Club { fn new() -> Club {…} fn save(&self) {…} }`). `lines` and `i` say where the line
   *  stands, for a signature that ends on a later one; not given where only the declaration's text is at hand. */
  parseReturnType?: (line: string, nameColumn?: number, lines?: readonly string[], i?: number) => string | null;
  /** Attribute-on-its-own-line syntax; see {@link AttributeLineSpec}. */
  attributeLine?: AttributeLineSpec;
  /**
   * What a handler body reads from the request, for frameworks whose handler
   * signature declares nothing (`c.ShouldBindJSON(&req)`, `req.content.decode`,
   * `params.require(:user)`). Called per extracted function/method with the
   * body lines; the result lands on `FunctionInfo.requestAccess` and the
   * project-level join copies it onto the route naming this handler.
   */
  extractRequestAccess?: (bodyLines: string[], fn: { name: string; params: ParamInfo[] }) => RouteParamInfo[];
  /**
   * What a handler body answers (`c.JSON(http.StatusCreated, gin.H{"id": id})`,
   * `render json: user, status: :created`): status and the body's type or
   * literal keys. Lands on `FunctionInfo.responses`; the project-level join
   * copies it onto the route naming this handler, as for request access.
   */
  extractResponses?: (bodyLines: string[], fn: { name: string; params: ParamInfo[] }) => RouteResponseInfo[];
  /** Splits the text into the lines that every reader of the spec gets, for a format whose lines no pattern reads.
   *  Absent: `splitLines`, which blanks a line that is too long for patterns. */
  splitLines?: (sourceText: string) => string[];
  /** Extract routes. `filePath` is the project-relative path (needed by
   *  convention-routed/static formats — e.g. an HTML page's URL is its path).
   *  `fns` are the file's top-level functions, already extracted. `facts`
   *  collects what a project-level route resolver needs beyond the rows
   *  (`FileAnalysis.routeFacts`), as on the tree-sitter path. `parsed` is true when a parser front end read the file's structure. */
  extractRoutes?: (lines: string[], classes: ClassInfo[], filePath?: string, fns?: FunctionInfo[], facts?: RouteFact[], parsed?: boolean) => RouteInfo[];
  /** Override class extraction entirely (for languages like Perl where packages are file-scoped). */
  extractClasses?: (lines: string[], fns: FunctionInfo[]) => ClassInfo[];
  /** Extract UI screens/forms — analog of the Delphi DFM parser for languages with designer code. */
  extractScreens?: (lines: string[], filePath: string, classes: ClassInfo[]) => ScreenInfo[];
  /**
   * The file's UI components with what each builds and where it navigates
   * (`FileAnalysis.uiComponents`), called right after `extractScreens` with the
   * same arguments; core joins them to screens across files.
   */
  extractUiComponents?: (lines: string[], filePath: string, classes: ClassInfo[]) => UiComponentInfo[];
  /** Functions of the file that open the component they are handed (`FileAnalysis.navigationHelpers`). */
  extractNavigationHelpers?: (lines: string[], functions: FunctionInfo[]) => string[];
  /**
   * Rendered sub-components from a template/markup file (the regex-path analog of
   * `AstExtractorHooks.subComponents`, used by Blazor `.razor`). Feeds the
   * project `componentUsage` graph and the screen builder's flat fallback.
   */
  extractSubComponents?: (lines: string[]) => SubComponentInfo[];
  /**
   * Interactive UI elements (buttons/inputs with handlers, bound fields) from a
   * template/markup file (regex-path analog of `AstExtractorHooks.interactiveElements`).
   */
  extractInteractiveElements?: (lines: string[]) => InteractiveElementInfo[];
  /** Detect API call sites — HTTP client calls, fetch patterns, etc. */
  extractDataSources?: (lines: string[], classes: ClassInfo[]) => DataSourceInfo[];
  /** Extract ORM entity relations (e.g. Prisma schema model relations). The
   *  `classes` arg is the already-extracted entity classes for this file. */
  extractEntityRelations?: (lines: string[], classes: ClassInfo[], imports: readonly ImportInfo[]) => EntityRelation[];
  /** Post-process extracted functions (e.g. SQL BEGIN/END-aware end-line patching). */
  postProcessFunctions?: (lines: string[], fns: FunctionInfo[], filePath?: string, parsed?: ParsedStructure) => FunctionInfo[];
  /**
   * `postProcessFunctions` / `postProcessClasses` only add facts to the functions and classes they are given — calls,
   * types, origins — and never add, remove, rename or move one, so a reading that needs only the functions' names and
   * spans (`regexStructure`, the control-flow graphs' names) leaves them out.
   */
  postProcessKeepsStructure?: true;
  /** Post-process extracted classes (e.g. C++ tagging QML_NAMED_ELEMENT registrations
   *  as decorators so the QML→C++ bridge resolver can join on them). */
  postProcessClasses?: (lines: string[], classes: ClassInfo[], filePath?: string, parsed?: ParsedStructure) => ClassInfo[];
  /** Named string constants (`#define CUE_TABLE "cues"`) — feeds the project-level
   *  dataSource target/entity macro resolution. */
  extractStringConstants?: (lines: string[]) => Record<string, string>;
  /** String values the file defines at its top level, by name → `FileAnalysis.moduleValues`
   *  (another file's `config.ApiUri` resolves here through the import graph). */
  extractModuleValues?: (lines: string[]) => Record<string, string>;
  /** Names the file lists in `extractModuleValues`' place because it cannot give them one value (`FileAnalysis.ambiguousModuleValues`). */
  extractAmbiguousModuleValues?: (lines: string[]) => string[];
  /** Typed variables the file declares at its top level (`FileAnalysis.moduleBindings`). */
  extractModuleBindings?: (lines: string[]) => import("../../../types/analysis.js").ModuleBindingInfo[];
  /** Variables the file declares at its package's top level, typed or not (`FileAnalysis.packageVariables`). */
  extractPackageVariables?: (lines: string[]) => Array<{ name: string; line: number }>;
  /** Procedures the file puts in its project's global scope (`FileAnalysis.projectGlobals`). Runs after the functions and classes are known. */
  extractProjectGlobals?: (lines: string[], classes: ClassInfo[], functions: FunctionInfo[], filePath: string) => import("../../../types/analysis.js").ProjectGlobal[];
  /** Names a bare call reaches on the file's own framework type (`FileAnalysis.implicitMembers`). */
  extractImplicitMembers?: (lines: string[], filePath: string) => string[];
  /** The namespaces whose module procedures the file reaches bare (`FileAnalysis.openNamespaces`). */
  extractOpenNamespaces?: (lines: string[]) => string[];
  /** The name in the file's package clause, where it splits a directory's files into packages (`FileAnalysis.packageClause`). */
  extractPackageClause?: (lines: string[]) => string | null;
  /** Function values the file's module-level code holds (`HANDLERS = { save: method(:save) }`) → `FileAnalysis.moduleValueFlow`. Runs after the functions and classes are known. */
  extractModuleValueFlow?: (lines: string[], analysis: import("../../../types/analysis.js").FileAnalysis) => import("../../../types/analysis.js").ValueFlowFact[];
  /**
   * Module references the toolchain follows that are not imports (Rust's
   * `mod x;`, `#[path]`, `include!`) → `FileAnalysis.pathReferences`, in the
   * dialect the language's `reachability` model resolves.
   */
  extractPathReferences?: (lines: string[]) => string[];
  /**
   * Dependency-injection container registrations in the file (get_it
   * `registerSingleton<Repo>(PgRepo())`, Swinject `register(Repo.self) { _ in
   * PgRepo() }`, wire `wire.Bind(new(Repo), new(*PgRepo))`) →
   * `FileAnalysis.diBindings`.
   */
  extractDiBindings?: (lines: string[], filePath: string) => DiBinding[];
  /** Types the file uses by address (Go `&Club{}`, `*Club`, `new(Club)`) → `FileAnalysis.addressedTypes`. */
  extractAddressedTypes?: (lines: string[]) => string[];
  /** Test targets a build manifest declares, with the directory each reads from (project-relative, posix) → `FileAnalysis.testTargets`. */
  extractTestTargets?: (lines: string[], filePath: string) => Array<{ name: string; dir: string }>;
  /** Modules a build manifest declares, with the directory each reads from (project-relative, posix) → `FileAnalysis.declaredModules`. */
  extractDeclaredModules?: (lines: string[], filePath: string) => Array<{ name: string; dir: string }>;
  /** Types of other modules the file hands on under their own name by an alias → `FileAnalysis.handedOnTypes`. Runs on the read functions and classes. */
  extractHandedOnTypes?: (lines: string[], analysis: FileAnalysis) => Array<{ name: string; module: string }>;
  /** Test suites a file runs through a runner function (Go testify `suite.Run(t, new(X))`) → `FileAnalysis.testSuites`. */
  extractTestSuites?: (lines: string[]) => Array<{ type: string; runner: string }>;
  /** Type aliases the file declares (Go `type A = B`, Rust `type A = B;`) → `FileAnalysis.typeAliases`. */
  extractTypeAliases?: (lines: string[]) => TypeAliasInfo[];
  /** The types the file declares as a collection of another type (`FileAnalysis.collectionTypes`). */
  extractCollectionTypes?: (lines: string[]) => TypeAliasInfo[];
  /** Namespace aliases the file declares (C++ `namespace lib = club::lib;`) → `FileAnalysis.namespaceAliases`. */
  extractNamespaceAliases?: (lines: string[]) => NamespaceAliasInfo[];
  /** The full paths of the inline namespaces the file opens (C++ `inline namespace v2 {`) → `FileAnalysis.inlineNamespaces`. */
  extractInlineNamespaces?: (lines: string[]) => string[];
  /** Every named namespace the file opens a body of, as its full path (C++) → `FileAnalysis.namespaceBodies`. */
  extractNamespaceBodies?: (lines: string[]) => string[];
  /** Every type-parameter name a template head of the file declares (C++) → `FileAnalysis.templateParameterNames`. */
  extractTemplateParameterNames?: (lines: string[]) => string[];
  /** Names of the object-like macros whose body is one bare name (C++ `#define TRUNK Boot`) → `FileAnalysis.renamingMacros`. */
  extractRenamingMacros?: (lines: string[]) => string[];
  /** Function-like macros the file defines outside function bodies (C family `#define`) → `FileAnalysis.macros`. */
  extractMacros?: (lines: string[], analysis: FileAnalysis) => MacroInfo[];
  /**
   * The package the file's declarations belong to → `FileAnalysis.packageName`
   * (Scala `package league.clubs`; a Swift file's module, the SwiftPM target its directory is).
   */
  extractPackageName?: (lines: string[], filePath: string) => string | null;
  /** Entry points that are not routes (scheduled jobs, commands) → `FileAnalysis.entryPoints`. */
  extractEntryPoints?: (lines: string[], filePath: string) => EntryPointInfo[];
  /** The path of the base URL each HTTP client of the file is built with, by client → `FileAnalysis.httpClientBases`. */
  extractHttpClientBases?: (lines: string[]) => Record<string, string>;
  /** Clients of other files this one gives another base → `FileAnalysis.httpClientRebases`. */
  extractHttpClientRebases?: (lines: string[]) => string[];
  /** HTTP clients and client proxies the file configures → `FileAnalysis.httpClientRegistrations`. */
  extractHttpClientRegistrations?: (lines: string[], filePath: string) => HttpClientRegistration[];
  /** Calls handing a path to a project function (a request wrapper's call sites) → `FileAnalysis.pathArgCalls`. */
  extractPathArgCalls?: (lines: string[]) => PathArgCall[];
  /** Keys the file declares a place for that no code reads (`FileAnalysis.configKeyReads`). */
  extractConfigKeyReads?: (lines: string[]) => NonNullable<FileAnalysis["configKeyReads"]>;
  /** Channel modules a file binds to topic patterns (a socket's `channel "match:*", MatchChannel`) → `FileAnalysis.channelBindings`. */
  extractChannelBindings?: (lines: string[]) => Array<{ module: string; topic: string; line: number }>;
  /** Handlers registered under a message name → `FileAnalysis.messageHandlers`. */
  extractMessageHandlers?: (lines: string[]) => Array<{ message: string; handler: string; line: number }>;
  /**
   * Locals whose type the body states (`let r: Repo = …`, `r := &PgRepo{}`,
   * `final repo = getIt<Repo>()`) → `FunctionInfo.localTypes`. Called per
   * function/method with its body lines (the declaration line's own body text
   * first, for one-line bodies).
   */
  /**
   * Marks `CallInfo.boundLocally` on the calls of a value the function binds itself, as a parser front end does.
   * Runs only for the line-scan reading (no parse); `code` is the file's lines with comments and strings blanked,
   * `filePath` the file's project-relative path.
   */
  markLocalCalls?: (code: readonly string[], fns: readonly FunctionInfo[], filePath: string) => void;
  /**
   * States how function values travel in the file (`FunctionInfo.valueFlow`, `FileAnalysis.moduleValueFlow`) from the
   * finished analysis: its functions, methods, calls, locals and classes are all set when this runs.
   */
  extractValueFlow?: (lines: readonly string[], analysis: FileAnalysis) => void;
  /** What a signature writes where it declares the parameter `name` by reference (Go `slot *func()`): a store to it is the caller's (`ValueCell.into`). */
  referenceParam?: (name: string) => RegExp;
  extractLocalTypes?: (bodyLines: string[], fn: { name: string; params: ParamInfo[] }, firstLine?: number) => NonNullable<FunctionInfo["localTypes"]>;
  /** The type aliases a body declares, `index` the 0-based line of `bodyLines` (`FunctionInfo.localAliases`). */
  extractLocalAliases?: (bodyLines: string[]) => Array<{ name: string; type: string; index: number }>;
  /**
   * The parameters of the function declared at `lines[i]`, for a language whose signature is not `name(a, b)`
   * (Objective-C's `- (void)sign:(Player *)p fee:(int)f`). Undefined reads the parenthesised list as usual.
   */
  extractParams?: (lines: string[], i: number, name: string) => ParamInfo[] | undefined;
}

/**
 * Control-flow keywords across the regex-path languages — never function
 * definitions, never linkable calls. Checked case-insensitively (VB `If (…)`).
 *
 * This name-level guard exists because per-pattern lookaheads cannot be made
 * safe: in `^\s*(?!if\b)…(?:[\w:<>,*&\s]+?[*&\s>])?(name)\(`, backtracking lets
 * `^\s*` give back a tab, the lookahead then passes on `\tif`, and the optional
 * type-part absorbs the whitespace — so `\t\tif (x) {` still captured `if` as a
 * function (40% of extracted C++ "functions" on a large Qt codebase).
 */
export const CONTROL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  "if", "else", "elseif", "elsif", "elif", "for", "foreach", "while", "do",
  "switch", "case", "when", "unless", "until", "try", "catch", "finally",
  "return", "throw", "sizeof", "typeof", "goto", "with", "using",
  "synchronized", "await", "yield", "defer",
  // Logical operators spelled as words (Lua, Python, Ruby, Perl, Elixir): `x and (y)` calls nothing;
  // nor does an anonymous `function (x)` (Lua, JavaScript).
  "and", "or", "not", "function",
]);

/** True when `name` is a control-flow keyword (any casing). */
export function isControlFlowKeyword(name: string): boolean {
  return CONTROL_FLOW_KEYWORDS.has(name.toLowerCase());
}

/** Common call names to filter out as noise */
export const CALL_NOISE = new Set([
  "len", "print", "println", "printf", "sprintf", "format", "write", "writeln",
  "append", "make", "new", "delete", "close", "open",
  "push", "pop", "map", "filter", "each", "select", "reject", "collect",
  "to_s", "to_i", "to_f", "to_h", "to_a", "to_json",
  "puts", "p", "raise", "require", "include", "extend",
  "isset", "empty", "unset", "echo", "var_dump", "die", "exit",
  // Ruby predicates that are always Object/ActiveSupport builtins. `valid?`
  // and `save!` are deliberately absent — those name real project methods.
  "nil?", "empty?", "present?", "blank?",
  "String", "Int", "Float", "Bool", "Array", "Dict", "Set",
  "Ok", "Err", "Some", "None", "vec", "Box", "Arc", "Rc",
]);

/** The length of `line`'s leading whitespace. */
const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;

/**
 * The 0-based line that ends the indented block opened on `lines[startIdx]`: the first line after `headEnd` that is no
 * deeper than it, blank lines and `#` comments passed over, or `lines.length`. In a language that closes its blocks
 * with a word this is the `end` line; the blank lines and comments just above it are not the block's (`indentBlockEnd`).
 */
export function dedentLine(lines: readonly string[], startIdx: number, headEnd = startIdx): number {
  const startIndent = indentOf(lines[startIdx]!);
  for (let i = headEnd + 1; i < lines.length; i++) {
    const trimmed = lines[i]!.trim();
    if (trimmed !== "" && !trimmed.startsWith("#") && indentOf(lines[i]!) <= startIndent) return i;
  }
  return lines.length;
}

/**
 * The 1-based last line of the indented block opened on `lines[startIdx]`: the last one before `dedentLine` that is not
 * blank and is indented deeper than the opener, so what stands between two blocks belongs to neither. `headEnd` is the
 * line the declaration's head ends on, which the block holds even where a wrapped parameter list closes in column 0.
 * Without `hashComments` a line that starts with `#` is code (an Erlang map `#{…}` written in column 0), and stays.
 */
export function indentBlockEnd(lines: readonly string[], startIdx: number, headEnd = startIdx, hashComments = true): number {
  const startIndent = indentOf(lines[startIdx]!);
  let end = dedentLine(lines, startIdx, headEnd);
  while (end > headEnd + 1 && (lines[end - 1]!.trim() === "" || (hashComments && indentOf(lines[end - 1]!) <= startIndent))) end--;
  return end;
}

/**
 * Estimate where a function/class body ends.
 * The strategy is configured via `style`; for `keyword-end`, the language spec
 * provides the `openRe`/`endRe` via the `keywordEnd` config. `hashComments`: see `indentBlockEnd`.
 */
export function findEndLine(
  lines: string[],
  startIdx: number,
  style: BlockStyle,
  keywordEnd?: KeywordEndConfig,
  hashComments = true,
): number {
  if (style === "indent") return indentBlockEnd(lines, startIdx, startIdx, hashComments);
  if (style === "indent-to-dedent") return dedentLine(lines, startIdx);

  if (style === "keyword-end") {
    if (!keywordEnd?.openRe.test(lines[startIdx])) return Math.min(startIdx + 30, lines.length);
    return keywordBlockEnd(lines, startIdx, keywordEnd) ?? Math.min(startIdx + 50, lines.length);
  }

  // brace
  let depth = 0;
  let started = false;
  // Bracket depth of the declaration HEAD, tracked only until the body opens,
  // so a parameter list spanning several lines isn't mistaken for a complete
  // declaration.
  let head = 0;
  // Preprocessor conditionals opened since the declaration began (`#if` … `#else` … `#endif` inside a base clause): an
  // alternate branch that reads as a complete head is not the end of the declaration.
  let conditionals = 0;
  for (let i = startIdx; i < lines.length; i++) {
    if (!started && i > startIdx) {
      if (/^\s*#\s*if/.test(lines[i])) conditionals++;
      else if (conditionals > 0 && /^\s*#\s*endif\b/.test(lines[i])) conditionals--;
    }
    for (const ch of lines[i]) {
      // Braces inside the parameter list (Dart's `({required X x})`, a JS `f({ a } = {})`) are the head's.
      if (!started && head > 0 && (ch === "{" || ch === "}")) head += ch === "{" ? 1 : -1;
      else if (ch === "{") { depth++; started = true; }
      else if (ch === "}") depth--;
      else if (!started && (ch === "(" || ch === "[")) head++;
      else if (!started && (ch === ")" || ch === "]")) head--;
    }
    if (started && depth <= 0) return i + 1;
    // A declaration that never opens a brace has no body — a C/C++ prototype,
    // a Scala abstract `def` or a brace-less `case class`. Without this the
    // scan runs on until the NEXT block closes and adopts it, so the following
    // class's methods and calls are attributed to this declaration.
    if (!started && head <= 0 && conditionals === 0 && declarationComplete(lines[i]) && !bodyFollows(lines, i + 1)) {
      return i + 1;
    }
  }
  return Math.min(startIdx + 30, lines.length);
}

/** The 1-based line closing the keyword block whose header is `lines[startIdx]`, or null when the file closes none (or it is no header). */
function keywordBlockEnd(lines: string[], startIdx: number, { openRe, endRe, alternativeArmRe, closedOnLineRe, lambdaOpens }: KeywordEndConfig): number | null {
  const keyword = lines[startIdx].match(openRe)?.[1].toLowerCase();
  if (!keyword) return null;
  const closesItself = (line: string): boolean => closedOnLineRe?.exec(line)?.[1]?.toLowerCase() === keyword;
  if (closesItself(lines[startIdx])) return startIdx + 1;

  let depth = 1;
  /** The last header of the kind, while no such block has closed since. */
  let lastOpened: string | null = null;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    // A nested header alone in its arm, which the next arm repeats: one block, closed once.
    if (lastOpened !== null && alternativeArmRe?.test(line) && repeatsHeader(lines, i + 1, keyword, openRe, endRe, headerName(lastOpened, openRe))) {
      depth--;
      continue;
    }
    // The header stands alone in its arm: the next arm repeats a header of this kind straight away, so only one of
    // the two is compiled and both share the body after the block. This one ends where its arm does.
    if (depth === 1 && alternativeArmRe?.test(line) && repeatsHeader(lines, i + 1, keyword, openRe, endRe)) return i;
    const open = line.match(openRe);
    const close = line.match(endRe);
    // In VB, single-line If / For Each x In y / etc. don't open a block.
    // We only count opens that don't close on the same line.
    const opened = open?.[1].toLowerCase() === keyword;
    if (opened && !close && !closesItself(line)) {
      depth++;
      lastOpened = line;
    } else if (opened ? close && close[1].toLowerCase() !== keyword : lambdaOpens?.(lines, i)?.toLowerCase() === keyword) depth++;
    if (close && close[1].toLowerCase() === keyword) {
      depth--;
      lastOpened = null;
      if (depth === 0) return i + 1;
    }
  }
  return null;
}

/** The name after a header's keyword, lower-cased, "" where none follows it. */
function headerName(line: string, openRe: RegExp): string {
  const at = openRe.exec(line);
  return (at && /^\s+(\w+)/.exec(line.slice(at.index + at[0].length))?.[1]?.toLowerCase()) ?? "";
}

/** True when the first code line from `from` on (blank and `'` comment lines skipped) opens a block of `keyword`, called `name` where one is given, that stays open. */
function repeatsHeader(lines: string[], from: number, keyword: string, openRe: RegExp, endRe: RegExp, name?: string): boolean {
  for (let i = from; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || /^\s*'/.test(line)) continue;
    return line.match(openRe)?.[1].toLowerCase() === keyword && !endRe.test(line) && (name === undefined || (name !== "" && headerName(line, openRe) === name));
  }
  return false;
}

/** Trailing tokens that mean the declaration continues on the next line. */
const CONTINUES_RE = /(?:[,=+\-*\/&|.:?<]|->|=>|\\|\b(?:extends|implements|with|throws|where))\s*$/;

/**
 * True when `line` reads as a complete declaration — non-blank, not a comment,
 * and not ending on an operator or inheritance keyword that carries over.
 */
function declarationComplete(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed === "") return false;
  if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("*")) return false;
  return !CONTINUES_RE.test(trimmed);
}

/**
 * True when the next code line opens or continues the declaration rather than
 * starting something new — Allman braces (`void f()` / `{`) and wrapped
 * inheritance clauses (`class Foo` / `  extends Bar {`).
 */
function bodyFollows(lines: string[], from: number): boolean {
  for (let i = from; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("//") || trimmed.startsWith("#") || trimmed.startsWith("/*") || trimmed.startsWith("*")) continue;
    return trimmed.startsWith("{") || /^(?:extends|implements|with|throws|where|:|,|->|=>|=|&&|\|\||\.)/.test(trimmed);
  }
  return false;
}

/** Where the block declared on line `i` ends: the spec's own reading, else `findEndLine`. */
export function blockEndLine(lines: string[], i: number, spec: RegexLangSpec): number {
  return spec.blockEnds?.(lines).get(i) ?? findEndLine(lines, i, resolveBlockStyle(spec), spec.keywordEnd, spec.lineCommentPrefixes.includes("#"));
}

/** Resolve the block style for a spec, honoring the legacy `indentBased` flag. */
export function resolveBlockStyle(spec: RegexLangSpec): BlockStyle {
  if (spec.blockStyle) return spec.blockStyle;
  if (spec.indentBased) return "indent";
  return "brace";
}

/** Set `fn.visibility` from the pattern's own reading of the declaration line, where it states one. */
function stateVisibility(fn: FunctionInfo, visibility: FnPattern["visibility"], line: string): void {
  const v = visibility?.(line, fn.name);
  if (v) fn.visibility = v;
}

/**
 * Where the item that starts at `column` of line `row` ends: behind its `}` or its `;`, or before the bracket around it.
 * Undefined where that is not above line `stop`.
 */
function itemEnd(code: readonly string[], row: number, column: number, stop: number): { row: number; column: number } | undefined {
  let depth = 0;
  for (let i = row; i < stop; i++) {
    const line = code[i]!;
    for (let k = i === row ? column : 0; k < line.length; k++) {
      const sign = line[k]!;
      if (sign === "{" || sign === "(" || sign === "[") depth++;
      else if (sign === "}" || sign === ")" || sign === "]") {
        if (depth === 0) return { row: i, column: k };
        if (--depth === 0 && sign === "}") return { row: i, column: k + 1 };
      } else if (sign === ";" && depth === 0) return { row: i, column: k + 1 };
    }
  }
  return undefined;
}

/** The lines the calls of a body are read from (`callSourceLines`), without the items that are their own (`ownBlocks`). */
function callLinesOfBody(lines: string[], from: number, to: number, spec: RegexLangSpec): string[] {
  const all = (spec.callSourceLines?.(lines) ?? lines) as string[];
  if (!spec.ownBlocks) return all;
  const { starts } = spec.ownBlocks;
  const code = spec.ownBlocks.lines(lines);
  const stop = Math.min(to, all.length);
  let out = all;
  for (let row = from, column = 0; row < stop; ) {
    starts.lastIndex = column;
    const m = starts.exec(code[row]!);
    if (!m) {
      row++;
      column = 0;
      continue;
    }
    if (out === all) out = all.slice();
    const end = itemEnd(code, row, m.index, stop) ?? { row: Math.min(stop, Math.max(row + 1, blockEndLine(lines, row, spec))), column: 0 };
    for (let i = row; i <= end.row && i < stop; i++) {
      const [a, b] = [i === row ? m.index : 0, i === end.row ? end.column : out[i]!.length];
      out[i] = out[i]!.slice(0, a) + " ".repeat(b - a) + out[i]!.slice(b);
    }
    ({ row, column } = end);
  }
  return out;
}

/** Generic regex-based function extraction driven by a spec. */
export function extractFunctionsWithSpec(lines: string[], spec: RegexLangSpec): FunctionInfo[] {
  const fns: FunctionInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isCommentLine(line, spec.lineCommentPrefixes)) continue;

    for (const { pattern, isExported, isAsync: asyncCheck, accept, keywordNames, rename, visibility } of spec.functionPatterns) {
      const m = line.match(pattern);
      if (m && m[1] && (keywordNames || !isControlFlowKeyword(m[1])) && (!accept || accept(lines, i))) {
        const endLine = blockEndLine(lines, i, spec);
        const inline = (spec.inlineBodyColumn ?? inlineBodyColumn)(line, line.indexOf(m[1], m.index ?? 0) + m[1].length);
        const callLines = callLinesOfBody(lines, i + 1, endLine, spec);
        const calls = extractCallsFromBody(callLines, i + 1, endLine, spec.lineCommentPrefixes, spec.callPatterns, inline >= 0 ? { line: i, column: inline } : undefined, spec.bareCallsAreSelf, spec.keywordsCaseSensitive);
        const fn: FunctionInfo = {
          name: rename ? rename(m[1], line) : m[1],
          params: spec.extractParams?.(lines, i, m[1]) ?? declaredParams(spec, lines, i, m[1]),
          returnType: spec.parseReturnType?.(line, line.indexOf(m[1], m.index ?? 0), lines, i) ?? null,
          isAsync: asyncCheck?.(line, lines, i) ?? false,
          isExported: isExported?.(line, m[1]) ?? true,
          decorators: attributeLinesAbove(lines, i, spec),
          calls,
          line: i + 1,
          endLine,
        };
        stateVisibility(fn, visibility, line);
        attachRequestAccess(fn, lines, i + 1, endLine, spec);
        attachLocalTypes(fn, lines, i, inline, endLine, spec);
        fns.push(fn);
        break;
      }
    }
    if (spec.splitHeaderLineMembers) fns.push(...functionsAfterHeaderLineClass(lines, i, spec));
  }
  return fns;
}

/**
 * Further `class`/`struct` heads on the same line after `from` (just past a prior one's closing `}`): each is its
 * own ClassInfo with members clipped to its braces, so `struct Twin { void home(){} }; struct Twin { void away(){} };`
 * never hands `away` to the first Twin.
 */
function pushOneLineSiblingClasses(classes: ClassInfo[], line: string, row: number, from: number, spec: RegexLangSpec): void {
  let at = from;
  while (at < line.length) {
    // Skip the prior class's trailing `;` so a line-anchored `^…class|struct` can match the next head.
    while (at < line.length && /[\s;]/.test(line[at]!)) at++;
    if (at >= line.length) break;
    const tail = " ".repeat(at) + line.slice(at);
    let hit: { getExtends?: (line: string) => string | null; getImplements?: (line: string) => string[]; kind?: ClassInfo["kind"]; name: string } | null = null;
    for (const { pattern, getExtends, getImplements, kind } of spec.classPatterns) {
      // Patterns are line-anchored (`^`); the blanked prefix keeps columns so they still match.
      const m = tail.match(pattern);
      if (m && m[1]) { hit = { getExtends, getImplements, kind, name: m[1] }; break; }
    }
    if (!hit) break;
    // Search from `at` (never m.index — the blanked prefix makes the match start at 0).
    const brace = line.indexOf("{", at);
    if (brace < 0) break;
    const close = headerLineClose(line, brace + 1);
    if (close < 0) break;
    // Blank prior classes on the line so headerLineMethods starts at this head's `{`.
    const clipped = " ".repeat(brace) + line.slice(brace, close) + " ".repeat(Math.max(0, line.length - close));
    const methods = headerLineMethods(clipped, row, spec);
    const decls = headerLineSegments(clipped, brace + 1).map((s) => " " + clipped.slice(s.from, s.to).trim());
    const properties = extractPropertiesFromBody(decls, spec.propertyPatterns, spec);
    const cls: ClassInfo = {
      name: hit.name,
      extends: hit.getExtends?.(line) ?? null,
      implements: hit.getImplements?.(line) ?? [],
      decorators: [],
      methods,
      properties,
      isExported: true,
      line: row + 1,
      endLine: row + 1,
    };
    if (hit.kind) cls.kind = hit.kind;
    classes.push(cls);
    at = close;
  }
}

/**
 * The function written after a one-line class's closing `}` on its line (`struct A { void f() {} }; void g() {}`):
 * the one match per line above reads the class's member, so what follows the class is read from the tail alone (the
 * text before it blanked, columns kept, so the line-anchored patterns still match).
 */
function functionsAfterHeaderLineClass(lines: string[], i: number, spec: RegexLangSpec): FunctionInfo[] {
  const line = lines[i]!;
  if (isCommentLine(line, spec.lineCommentPrefixes) || !line.includes("{")) return [];
  // The `{` that opens the class body: the first one after the class's own head.
  let head: RegExpMatchArray | null = null;
  for (const c of spec.classPatterns) {
    head = line.match(c.pattern);
    if (head) break;
  }
  const brace = head ? line.indexOf("{", head.index ?? 0) : -1;
  if (brace < 0) return [];
  let close = headerLineClose(line, brace + 1);
  if (close < 0) return [];
  // Skip further one-line class siblings (`struct A {…}; struct B {…}; void g() {}`) so `g` is read, not `B`'s member.
  if (spec.splitHeaderLineMembers) {
    while (close < line.length) {
      const after = " ".repeat(close) + line.slice(close).replace(/^\s*;/, " ");
      let sibling: RegExpMatchArray | null = null;
      for (const c of spec.classPatterns) {
        sibling = after.match(c.pattern);
        if (sibling) break;
      }
      if (!sibling) break;
      // Search from `close` (never sibling.index — the blanked prefix makes the match start at 0).
      const nextBrace = line.indexOf("{", close);
      if (nextBrace < 0) break;
      const nextClose = headerLineClose(line, nextBrace + 1);
      if (nextClose < 0) break;
      close = nextClose;
    }
  }
  const tail = " ".repeat(close) + line.slice(close).replace(/^\s*;/, " ");
  if (!tail.trim()) return [];
  for (const { pattern, isExported, isAsync: asyncCheck, keywordNames, rename, visibility } of spec.functionPatterns) {
    const m = tail.match(pattern);
    if (!m || !m[1] || (!keywordNames && isControlFlowKeyword(m[1]))) continue;
    // The body usually ends on this line; one that runs on is measured from the tail.
    const opens = (tail.match(/\{/g) ?? []).length;
    const view = opens === (tail.match(/\}/g) ?? []).length ? [tail] : [tail, ...lines.slice(i + 1)];
    const endLine = i + blockEndLine(view, 0, spec);
    const at = tail.indexOf(m[1], m.index ?? 0);
    const inline = (spec.inlineBodyColumn ?? inlineBodyColumn)(tail, at + m[1].length);
    const calls = extractCallsFromBody(view, 1, endLine - i, spec.lineCommentPrefixes, spec.callPatterns, inline >= 0 ? { line: 0, column: inline } : undefined, spec.bareCallsAreSelf, spec.keywordsCaseSensitive)
      .map((c) => ({ ...c, line: c.line + i }));
    const fn: FunctionInfo = {
      name: rename ? rename(m[1], tail) : m[1],
      params: declaredParams(spec, view, 0, m[1]),
      returnType: spec.parseReturnType?.(tail, at, view, 0) ?? null,
      isAsync: asyncCheck?.(tail, view, 0) ?? false,
      isExported: isExported?.(tail, m[1]) ?? true,
      decorators: [],
      calls,
      line: i + 1,
      endLine,
    };
    stateVisibility(fn, visibility, tail);
    attachLocalTypes(fn, view, 0, inline, endLine - i, spec);
    AFTER_CLASS_FUNCTIONS.add(fn);
    return [fn];
  }
  return [];
}

/** The functions read after a one-line class's closing `}`: free functions, never the class's members, whatever their line. */
export const AFTER_CLASS_FUNCTIONS = new WeakSet<FunctionInfo>();

/**
 * The functions a parser read (`ParsedStructure`), built as `extractFunctionsWithSpec` builds the ones its
 * patterns find: the span and the calls are the parser's, and the rest — parameters, return type, exported,
 * attributes, request access, local types — is read off the lines by the same spec hooks, so the two
 * readings differ only where the parser and the patterns disagree on what is a function and a call.
 */
export function extractFunctionsFromParse(lines: string[], spec: RegexLangSpec, spans: readonly ParsedFunctionSpan[]): FunctionInfo[] {
  return spans.map((span) => {
    const i = span.line - 1;
    const line = lines[i] ?? "";
    const pattern = spec.functionPatterns.find((p) => p.pattern.test(line));
    const declared = new RegExp(`(?<![\\w$])${escapeRegex(span.name)}\\s*[<(\\[]`).exec(line);
    const at = declared ? declared.index : line.indexOf(span.name);
    const inline = at >= 0 ? (spec.inlineBodyColumn ?? inlineBodyColumn)(line, at + span.name.length) : -1;
    const fn: FunctionInfo = {
      name: span.name,
      params: spec.extractParams?.(lines, i, span.name) ?? declaredParams(spec, lines, i, span.name),
      returnType: spec.parseReturnType?.(line, at, lines, i) ?? null,
      isAsync: pattern?.isAsync?.(line, lines, i) ?? false,
      isExported: span.isExported ?? pattern?.isExported?.(line, span.name) ?? true,
      decorators: attributeLinesAbove(lines, i, spec),
      calls: span.calls,
      line: span.line,
      endLine: span.endLine,
    };
    stateVisibility(fn, pattern?.visibility, line);
    if (span.isConstructor) fn.isConstructor = true;
    if (span.specializedOn) fn.specializedOn = span.specializedOn;
    if (span.specializedIn) fn.specializedIn = span.specializedIn;
    if (span.objectBinding) fn.objectBinding = span.objectBinding;
    if (span.noConversion) fn.noConversion = true;
    if (span.openOwner) fn.openOwner = true;
    if (span.testCase) fn.testCase = span.testCase;
    if (span.valueFlow?.length) fn.valueFlow = spec.referenceParam ? markStores(span.valueFlow, referenceParams(span.valueFlow, fn.params, () => signatureText(lines, span), spec.referenceParam), "into") : span.valueFlow;
    attachRequestAccess(fn, lines, span.line, span.endLine, spec);
    attachLocalTypes(fn, lines, i, inline, span.endLine, spec);
    return fn;
  });
}

/** A function's text from its name to the brace that opens its body (`interface{}` opens none). */
function signatureText(lines: readonly string[], span: ParsedFunctionSpan): string {
  const text = lines.slice(span.line - 1, span.endLine).join("\n");
  const from = Math.max(0, text.indexOf(span.name));
  const body = text.slice(from).search(/\{(?!\s*\})/);
  return body < 0 ? text.slice(from) : text.slice(from, from + body);
}

/** Stacked own-line attributes immediately above line `i` (nearest last). */
export function attributeLinesAbove(lines: string[], i: number, spec: RegexLangSpec): string[] {
  const re = spec.attributeLine?.pattern;
  if (!re) return [];
  const out: string[] = [];
  for (let j = i - 1; j >= 0; j--) {
    let m = lines[j]!.match(re);
    let joinedLines = false;
    // A trailing comment after the attribute (`)] // why`) is not part of it: the first
    // ` //` past the last quote, so a URL inside a string stays.
    const uncommented = (l: string): string => {
      let at = l.indexOf("//", l.lastIndexOf('"') + 1);
      while (at > 0 && !/\s/.test(l[at - 1]!)) at = l.indexOf("//", at + 1);
      return (at > 0 ? l.slice(0, at) : l).trim();
    };
    if (!m && /[\])]$/.test(uncommented(lines[j]!))) {
      // An attribute over several lines (`#[cfg_attr(⏎ feature = "x",⏎ derive(Queryable)⏎)]`): its
      // lines joined, when the first bracket it opens closes only at its end.
      for (let k = j - 1; k >= Math.max(0, j - 10); k--) {
        const joined = lines.slice(k, j + 1).map(uncommented).join(" ");
        const hit = joined.match(re);
        if (hit && closesAtEnd(joined)) { m = hit; j = k; joinedLines = true; break; }
      }
    }
    if (!m) {
      const trimmed = lines[j]!.trim();
      // A blank line or a doc comment (`/// A club.` between the attributes and the struct) does not end a stack.
      if (trimmed === "" || spec.lineCommentPrefixes?.some((p) => trimmed.startsWith(p))) continue;
      break;
    }
    const text = (m[1] ?? m[0]).trim();
    out.unshift(joinedLines ? text.replace(/([([])\s+/g, "$1").replace(/,?\s+([)\]])/g, "$1") : text);
  }
  return out;
}

/** Whether the first bracket `text` opens closes at its last bracket, and none before. */
function closesAtEnd(text: string): boolean {
  let depth = 0;
  let opened = false;
  const last = text.trimEnd().length - 1;
  for (let k = 0; k <= last; k++) {
    const c = text[k]!;
    if (c === "(" || c === "[" || c === "{") { depth++; opened = true; }
    else if (c === ")" || c === "]" || c === "}") {
      depth--;
      if (depth === 0 && opened && k < last) return false;
    }
  }
  return opened && depth === 0;
}

/**
 * Column where a declaration line's own body text starts — after the `{`,
 * `=>` or `=` that opens a one-line body (`func (s *S) One() { s.repo.Find() }`,
 * `def f(r: R): Unit = r.load()`, `void f() => _repo.save();`) — or -1 when
 * the line opens no body. `from` is the end of the declared name; brackets
 * after it (the parameter list, a Go receiver, default values) are skipped.
 */
export function inlineBodyColumn(line: string, from: number): number {
  if (from <= 0) return -1;
  let depth = 0;
  for (let k = from; k < line.length; k++) {
    const c = line[k]!;
    if (c === "(" || c === "[") depth++;
    else if (c === ")" || c === "]") depth = Math.max(0, depth - 1);
    else if (depth === 0) {
      if (c === "{") return k + 1;
      if (c === "=") {
        const next = line[k + 1];
        const prev = line[k - 1];
        if (next === ">") return k + 2;
        if (next !== "=" && prev !== "=" && prev !== "!" && prev !== "<" && prev !== ">" && prev !== ":") {
          // `local f = function(x)` binds a function literal: its body is
          // not on this line's terms, and `function(` is no call.
          return /^\s*(?:function|func|fun|fn|sub|lambda|proc)\b/.test(line.slice(k + 1)) ? -1 : k + 1;
        }
      }
    }
  }
  return -1;
}

function attachLocalTypes(fn: FunctionInfo, lines: string[], declLine: number, inline: number, to: number, spec: RegexLangSpec): void {
  if (!spec.extractLocalTypes && !spec.extractLocalAliases) return;
  const body = lines.slice(declLine + 1, Math.min(to, lines.length));
  if (inline >= 0) body.unshift(lines[declLine]!.slice(inline));
  // The 1-based line the body's first line is on: the declaration's own where the body starts on it.
  const first = declLine + (inline >= 0 ? 1 : 2);
  const locals = spec.extractLocalTypes?.(body, fn, first) ?? [];
  if (locals.length > 0) fn.localTypes = locals;
  const aliases = spec.extractLocalAliases?.(body) ?? [];
  if (aliases.length > 0) fn.localAliases = aliases.map((a) => ({ name: a.name, type: a.type, line: first + a.index }));
}

function attachRequestAccess(fn: FunctionInfo, lines: string[], from: number, to: number, spec: RegexLangSpec): void {
  if (spec.extractResponses) {
    const responses = spec.extractResponses(lines.slice(from, Math.min(to, lines.length)), fn);
    if (responses.length > 0) fn.responses = responses;
  }
  if (!spec.extractRequestAccess) return;
  const access = spec.extractRequestAccess(lines.slice(from, Math.min(to, lines.length)), fn);
  if (access.length > 0) fn.requestAccess = access;
}

/** For each line of `outer`, counted from its header, 1 where it lies below the header of one of the `inner` classes and within it. */
function linesInside(inner: readonly ClassInfo[], outer: ClassInfo): Uint8Array {
  const inside = new Uint8Array(outer.endLine - outer.line + 1);
  for (const c of inner) inside.fill(1, c.line + 1 - outer.line, c.endLine + 1 - outer.line);
  return inside;
}

/** Generic class extraction driven by a spec. */
export function extractClassesWithSpec(lines: string[], spec: RegexLangSpec): ClassInfo[] {
  const classes: ClassInfo[] = [];
  const heads = spec.classSourceLines?.(lines) ?? lines;
  /** The 1-based line of each property read from a class's body lines, in order. */
  const propertyLines = new Map<ClassInfo, number[]>();
  const keywordEnd = resolveBlockStyle(spec) === "keyword-end" ? spec.keywordEnd : undefined;
  /** The keyword-delimited classes whose end was found: a guessed extent takes no field from another class. */
  const closed = new Set<ClassInfo>();

  for (let i = 0; i < lines.length; i++) {
    // A comment is not a declaration. Prose mentioning a keyword — "…only the
    // first superclass AND protocol…" — otherwise yields a phantom class.
    if (isCommentLine(lines[i], spec.lineCommentPrefixes)) continue;

    for (const { pattern, getExtends, getImplements, kind } of spec.classPatterns) {
      const m = heads[i]!.match(pattern);
      if (m && m[1]) {
        const closedAt = keywordEnd ? keywordBlockEnd(lines, i, keywordEnd) : null;
        const endLine = closedAt ?? blockEndLine(lines, i, spec);
        const bodyLines = lines.slice(i + 1, endLine);

        // Extract methods from body
        const methods: FunctionInfo[] = [];
        for (let j = 0; j < bodyLines.length; j++) {
          const bodyLine = bodyLines[j];
          if (isCommentLine(bodyLine, spec.lineCommentPrefixes)) continue;

          for (const { pattern: fnPat, isExported, isAsync: asyncCheck, accept, keywordNames, rename, visibility } of spec.functionPatterns) {
            const fm = bodyLine.match(fnPat);
            if (fm && accept && !accept(lines, i + 1 + j)) continue;
            if (fm && fm[1] && (keywordNames || !isControlFlowKeyword(fm[1]))) {
              const methodStart = i + 1 + j;
              const methodEnd = blockEndLine(lines, methodStart, spec);
              const inline = (spec.inlineBodyColumn ?? inlineBodyColumn)(bodyLine, bodyLine.indexOf(fm[1], fm.index ?? 0) + fm[1].length);
              const callLines = callLinesOfBody(lines, methodStart + 1, methodEnd, spec);
              const calls = extractCallsFromBody(callLines, methodStart + 1, methodEnd, spec.lineCommentPrefixes, spec.callPatterns, inline >= 0 ? { line: methodStart, column: inline } : undefined, spec.bareCallsAreSelf, spec.keywordsCaseSensitive);
              const method: FunctionInfo = {
                name: rename ? rename(fm[1], bodyLine) : fm[1],
                params: spec.extractParams?.(lines, methodStart, fm[1]) ?? declaredParams(spec, lines, methodStart, fm[1]),
                returnType: spec.parseReturnType?.(bodyLine, bodyLine.indexOf(fm[1], fm.index ?? 0), lines, methodStart) ?? null,
                isAsync: asyncCheck?.(bodyLine, lines, methodStart) ?? false,
                isExported: isExported?.(bodyLine, fm[1]) ?? true,
                decorators: attributeLinesAbove(lines, methodStart, spec),
                calls,
                line: methodStart + 1,
                endLine: methodEnd,
              };
              stateVisibility(method, visibility, bodyLine);
              attachRequestAccess(method, lines, methodStart + 1, methodEnd, spec);
              attachLocalTypes(method, lines, methodStart, inline, methodEnd, spec);
              methods.push(method);
              break;
            }
          }
        }

        // A class written on one line (`class UserRepo { func save() -> Int { 1 } }`):
        // its methods sit on the header line itself, after the body's `{` — clipped to that
        // class's own closing `}`, so a sibling `struct Twin {…}; struct Twin {…};` does not
        // hand the second class's members to the first.
        const oneLine = endLine === i + 1 && resolveBlockStyle(spec) === "brace";
        const headAt = m.index ?? 0;
        const braceAt = oneLine ? lines[i]!.indexOf("{", headAt) : -1;
        const closeAt = braceAt >= 0 ? headerLineClose(lines[i]!, braceAt + 1) : -1;
        const clipped = oneLine && closeAt >= 0
          ? lines[i]!.slice(0, closeAt) + " ".repeat(Math.max(0, lines[i]!.length - closeAt))
          : lines[i]!;
        if (methods.length === 0 && oneLine) {
          methods.push(...headerLineMethods(clipped, i, spec));
        }

        // Extract properties (typed fields). A wrapped header (`class A extends B`
        // / `    implements C {`, a Scala constructor list over several lines)
        // opens its body on a LATER line: scan from there, or that `{` puts
        // every field at depth 1 and they are all skipped.
        let open = i;
        if (resolveBlockStyle(spec) === "brace") {
          while (open < endLine - 1 && !lines[open]!.includes("{")) open++;
          if (!lines[open]!.includes("{")) open = i;
        }
        const at: number[] = [];
        const properties: PropertyInfo[] = extractPropertiesFromBody(lines.slice(open + 1, endLine), spec.propertyPatterns, spec, at);
        // The fields of a class written on one line sit on its header line, after the `{`.
        if (spec.splitHeaderLineMembers && oneLine) {
          const brace = clipped.indexOf("{", headAt);
          if (brace >= 0) {
            const decls = headerLineSegments(clipped, brace + 1).map((s) => " " + clipped.slice(s.from, s.to).trim());
            properties.push(...extractPropertiesFromBody(decls, spec.propertyPatterns, spec));
          }
        }

        const cls: ClassInfo = {
          name: m[1],
          extends: getExtends?.(lines[i]) ?? null,
          implements: getImplements?.(lines[i]) ?? [],
          decorators: attributeLinesAbove(lines, i, spec),
          methods,
          properties,
          isExported: true,
          line: i + 1,
          endLine,
        };
        if (kind) cls.kind = kind;
        classes.push(cls);
        if (closedAt !== null) closed.add(cls);
        propertyLines.set(cls, at.map((k) => open + 2 + k));
        // Further one-line classes on the same line after this one's `}` (`struct A {…}; struct B {…};`).
        if (spec.splitHeaderLineMembers && oneLine && closeAt >= 0) {
          pushOneLineSiblingClasses(classes, lines[i]!, i, closeAt, spec);
        }
        break;
      }
    }
  }
  // A method belongs to its innermost class: one nested in another
  // (`module Admin` … `class UsersController`) takes its methods out of the
  // outer one, which would otherwise claim them a second time. So does a field
  // where keywords delimit blocks; between braces the depth told it already.
  for (const outer of classes) {
    const inner = classes.filter((c) => c !== outer && c.line > outer.line && c.endLine <= outer.endLine);
    if (inner.length === 0) continue;
    const inMethods = linesInside(inner, outer);
    outer.methods = outer.methods.filter((m) => !inMethods[m.line - outer.line]);
    const at = propertyLines.get(outer);
    if (!at?.length || !closed.has(outer)) continue;
    const inFields = linesInside(inner.filter((c) => closed.has(c)), outer);
    outer.properties = outer.properties.filter((_, k) => !inFields[at[k]! - outer.line]);
  }
  return classes;
}

/** Generic import extraction. */
export function extractImportsWithSpec(lines: string[], spec: RegexLangSpec): ImportInfo[] {
  const imports: ImportInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    for (const { pattern, getSource, getSpecifiers, getIncludeStem, getAliases, getInScope, isGlob } of spec.importPatterns) {
      const m = lines[i].match(pattern);
      if (m) {
        // An empty source names nothing to load (`@use "sass:math"`, a URL).
        const source = getSource(m);
        if (!source) break;
        const aliases = getAliases?.(m);
        const includeStem = getIncludeStem?.(m);
        const inScope = getInScope?.(m);
        imports.push({
          source,
          specifiers: getSpecifiers?.(m) ?? [],
          isDefault: false,
          isNamespace: false,
          isType: false,
          line: i + 1,
          ...(includeStem ? { includeStem } : {}),
          ...(aliases && Object.keys(aliases).length > 0 ? { aliases } : {}),
          ...(inScope ? { inScope } : {}),
          ...(isGlob?.(m) ? { glob: true as const } : {}),
        });
        break;
      }
    }
  }
  return imports;
}

/** Generic exports (from public functions/classes). */
export function deriveExportsFromFnClasses(fns: FunctionInfo[], classes: ClassInfo[]): ExportInfo[] {
  const exports: ExportInfo[] = [];
  for (const fn of fns) {
    if (fn.isExported) exports.push({ name: fn.name, kind: "function", line: fn.line });
  }
  for (const cls of classes) {
    exports.push({ name: cls.name, kind: "class", line: cls.line });
  }
  return exports;
}

function isCommentLine(line: string, prefixes: string[]): boolean {
  const trimmed = line.trimStart();
  return prefixes.some((p) => trimmed.startsWith(p)) || trimmed.startsWith("/*");
}

/**
 * Default parameter parser — works for `name`, `name: Type`, `type name`.
 * Languages with unusual syntax (PHP `$var`, VB `name As Type`) should provide
 * their own `parseParam` via the spec.
 */
function defaultParseParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/[\s:]+/).filter(Boolean);
  const name = parts.find((s) => /^[a-z_]/i.test(s) && !["self", "cls", "&self", "&mut"].includes(s)) ?? parts[0];
  if (!name) return null;
  return { name, type: null, defaultValue: null };
}

/** Extract parameters from a function declaration line using a language-specific parser. */
export function extractParamsFromLine(line: string, parseParam: ParamParser = defaultParseParam): ParamInfo[] {
  return extractParamsFromDeclaration([line], 0, null, parseParam);
}

/** The lines a parameter list may span where the language states no other limit. */
const PARAM_LINES = 12;

/**
 * The parameter list of the declaration starting at `lines[i]`: the balanced
 * `(…)` that follows the function NAME (so a Go receiver `func (h *H) Get(`
 * is skipped), continued across following lines when the signature wraps,
 * and split only at depth-0 commas so `Json(p): Json<T>` and
 * `Map<String, Int>` stay whole.
 */
export function extractParamsFromDeclaration(
  lines: string[],
  i: number,
  name: string | null,
  parseParam: ParamParser = defaultParseParam,
  /** Dart's optional groups (`{required this.a, this.b}`, `[int x = 0]`): each entry inside a brace or bracket pair is a parameter. */
  groups = false,
  /** The list may hold `//` and block comments (C family): they are blanked, column for column, before it is read. */
  comments = false,
  /** The most lines the list may span (`RegexLangSpec.paramLines`); a longer one reads as none. */
  maxLines = PARAM_LINES,
  /** Cuts the list at its commas (`RegexLangSpec.splitParams`). */
  split: (list: string) => string[] = splitBracketedArgs,
): ParamInfo[] {
  // Both ways of finding the list start at a `(` of this line.
  if (!lines[i]?.includes("(")) return [];
  if (!comments) return readParamList(lines, i, name, parseParam, groups, maxLines, split) ?? [];
  // Nearly every list closes within a few lines, so a longer window is blanked only for one that does not.
  for (const span of maxLines > PARAM_LINES ? [PARAM_LINES, maxLines] : [maxLines]) {
    // Same line count and lengths, so the columns read still hold; with no `/` there is no comment to blank.
    const window = lines.slice(i, i + span);
    const code = window.some((l) => l.includes("/"))
      ? blankStringAwareComments(window.join("\n"), { quotes: '"', stringsEndAtLine: true }).split("\n")
      : window;
    const params = readParamList(code, 0, name, parseParam, groups, span, split);
    if (params) return params;
  }
  return [];
}

/** What stands between a declared name and its parameters, up to the `(`: the `]` of VB's `[name](`, blanks. */
const LIST_AFTER_NAME = /\]?\s*\(/y;

/** The same as the language of `spec` writes its lists. */
function declaredParams(spec: RegexLangSpec, lines: string[], i: number, name: string): ParamInfo[] {
  return extractParamsFromDeclaration(lines, i, name, spec.parseParam, false, spec.paramComments, spec.paramLines, spec.splitParams);
}

/** The parameters of the list `extractParamsFromDeclaration` finds at `lines[i]`; null for one still open after `maxLines` lines. */
function readParamList(lines: string[], i: number, name: string | null, parseParam: ParamParser, groups: boolean, maxLines: number, split: (list: string) => string[]): ParamInfo[] | null {
  const first = lines[i]!;
  let start = -1;
  if (name) {
    // `name(`, `name (`, VB `[name](`, Perl `name :Path(...)` (attributes carry
    // parens too — take the paren right after the name only).
    // It ends the match: a name may hold parentheses of its own (C++ `operator()(int a)`).
    for (let at = first.indexOf(name); at >= 0 && start < 0; at = first.indexOf(name, at + 1)) {
      if (at > 0 && /\w/.test(first[at - 1]!)) continue;
      LIST_AFTER_NAME.lastIndex = at + name.length;
      if (LIST_AFTER_NAME.test(first)) start = LIST_AFTER_NAME.lastIndex - 1;
    }
  }
  if (start < 0) {
    start = first.indexOf("(");
    // A call after the body began (`def apple = push(subs)`, `def total: Int = sum(xs)`,
    // `def x; go(y); end`) holds no parameters — a `(` right after a name, past an `=` or `;`.
    // A function literal's list right after the `=` stays (`getCars = (req, res) ->`).
    const at = name ? first.indexOf(name) : -1;
    const between = start >= 0 && at >= 0 && at < start ? first.slice(at + name!.length, start) : "";
    if (/(?:(?<![=!<>])=(?![=>~])|;).*\w\s*$/.test(between)) start = -1;
  }
  if (start < 0) return [];

  // Balanced scan, continuing onto later lines for a wrapped signature.
  let text = "";
  let depth = 0;
  let closed = false;
  for (let li = i; li < Math.min(lines.length, i + maxLines) && !closed; li++) {
    const line = lines[li]!;
    for (let c = li === i ? start : 0; c < line.length; c++) {
      const ch = line[c]!;
      if (ch === "(") {
        depth++;
        if (depth === 1) continue;
      } else if (ch === ")") {
        depth--;
        if (depth === 0) {
          closed = true;
          break;
        }
      }
      text += ch;
    }
    if (!closed) text += " ";
  }
  if (!closed) return null;

  const result: ParamInfo[] = [];
  if (!text.trim()) return result;
  const pieces = split(text);
  for (const p of groups ? pieces.flatMap(ungroupParams) : pieces) {
    const param = parseParam(p);
    if (param && param.name && param.name.length > 0) result.push(param);
  }
  return result;
}

/** `{a, b}` / `[a, b]` as its entries; any other piece as it is. */
function ungroupParams(piece: string): string[] {
  const t = piece.trim();
  const open = t[0];
  if (open !== "{" && open !== "[") return [piece];
  const close = open === "{" ? "}" : "]";
  return t.endsWith(close) ? splitBracketedArgs(t.slice(1, -1)) : [piece];
}

/** Split on commas outside `()`, `[]`, `<>`, `{}` and quotes. */
export function splitBracketedArgs(text: string): string[] {
  return splitTopLevelWith(text, { brackets: "()[]<>{}", quotes: "\"'", clamp: true });
}

/**
 * Fields declared directly in a class body, read with the language's own patterns. The body slice also contains
 * every method body, where an annotated local (`let total: Int = 0`) is shaped exactly like a field, so only
 * declarations at the body's own brace depth count. Where keywords or indentation delimit blocks a brace is a
 * value (`"{"`, `{1, 2}`), every match is kept, and a caller tells a nested class's fields by `linesOut`.
 */
function extractPropertiesFromBody(
  bodyLines: string[],
  propertyPatterns: PropertyPattern[] = [],
  spec?: RegexLangSpec,
  /** Receives the index in `bodyLines` of each property returned. */
  linesOut?: number[],
): PropertyInfo[] {
  const properties: PropertyInfo[] = [];
  const braces = !spec || resolveBlockStyle(spec) === "brace";
  let depth = 0;
  for (let i = 0; i < bodyLines.length; i++) {
    const line = bodyLines[i]!;
    if (depth === 0) {
      for (const pp of propertyPatterns) {
        const m = line.match(pp.pattern);
        if (!m) continue;
        const prop = pp.build(m, line);
        if (prop) {
          if (spec) {
            const attrs = attributeLinesAbove(bodyLines, i, spec);
            if (attrs.length > 0) prop.decorators = [...(prop.decorators ?? []), ...attrs];
          }
          properties.push(prop);
          linesOut?.push(i);
        }
      }
    }
    if (!braces) continue;
    // Applied AFTER the match so a computed property (`var x: Int { … }`) is
    // still read on the line that opens its accessor block.
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") depth = Math.max(0, depth - 1);
    }
  }
  return properties;
}

/** A C-family line with its one-line `/* … *\/` comments, its `//` tail and its string literals blanked (offsets kept). */
export function blankCFamilyLine(line: string): string {
  return blankStringLiterals(line.replace(/\/\*.*?\*\//g, (c) => " ".repeat(c.length)), ["//"]);
}

/**
 * `line` with the text inside string literals blanked (same length, so match
 * columns stay true) — `'UserService($baseUrl)'` names no call. Interpolated
 * expressions are code and are kept: `${…}` (Dart, Kotlin, JS-ish), `#{…}`
 * (Ruby, Elixir), `\(…)` (Swift). A `'` right after a word character, `&`, `<`
 * or another quote is not an opening quote (Rust lifetimes `&'a`, Haskell
 * primes `foldl'`); an unterminated quote leaves the rest of the line as is.
 */
export function blankStringLiterals(line: string, commentPrefixes: readonly string[] = []): string {
  // VB-family: `'` starts a comment, never a string, and strings have no
  // backslash escapes (`"C:\temp\"` ends at its last quote; `""` is a quote).
  const vbStyle = commentPrefixes.includes("'");
  if (!line.includes('"') && !line.includes("'") && !commentPrefixes.some((p) => line.includes(p))) return line;
  // A comment can only start where one of its prefixes' first characters stands.
  const commentStarts = commentPrefixes.length > 0 && commentPrefixes.every((p) => p.length > 0)
    ? new Set(commentPrefixes.map((p) => p[0]!))
    : undefined;
  const commentAt = (i: number): boolean =>
    (commentStarts === undefined || commentStarts.has(line[i]!)) && commentPrefixes.some((p) => line.startsWith(p, i));
  // The code between literals is copied as one slice, never a character at a time.
  let out = "";
  let from = 0;
  let i = 0;
  while (i < line.length) {
    const c = line[i]!;
    // A trailing comment is not code: blank the rest of the line.
    if (commentPrefixes.length > 0 && commentAt(i)) return out + line.slice(from, i) + " ".repeat(line.length - i);
    const opens =
      c === '"' ||
      (c === "'" && !vbStyle && !(i > 0 && /[\w&<'"]/.test(line[i - 1]!)));
    if (opens) {
      let close = -1;
      for (let k = i + 1; k < line.length; k++) {
        if (!vbStyle && line[k] === "\\") { k++; continue; }
        if (line[k] === c) {
          if (vbStyle && line[k + 1] === c) { k++; continue; }
          close = k;
          break;
        }
      }
      if (close < 0) return out + line.slice(from);
      // `$"Hi {name.Trim()}"` (C#/VB interpolation, also `$@"…"`/`@$"…"`).
      const braceHoles = /\$@?$|@\$$/.test(line.slice(Math.max(0, i - 2), i));
      out += line.slice(from, i) + c + keepInterpolations(line.slice(i + 1, close), braceHoles) + c;
      i = close + 1;
      from = i;
      continue;
    }
    i++;
  }
  return out + line.slice(from);
}

/** The text of a string with all but what it computes as spaces: the holes that {@link blankStringLiterals} keeps. */
export function keepInterpolations(body: string, braceHoles = false): string {
  // Runs of blanked characters are written at once, and a hole is told by its
  // two characters without slicing them out.
  let out = "";
  let blanks = 0;
  const keep = (from: number, open: string): number => {
    const closeCh = open === "{" ? "}" : ")";
    let depth = 0;
    let k = from;
    for (; k < body.length; k++) {
      if (body[k] === open) depth++;
      else if (body[k] === closeCh && --depth === 0) break;
    }
    return k;
  };
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
    const next = body[i + 1];
    let end = -1;
    // `{expr}` hole of a `$"…"` string (`{{` is a literal brace).
    if (braceHoles && c === "{" && next !== "{") end = keep(i, "{");
    else if (((c === "$" || c === "#") && next === "{") || (c === "\\" && next === "(")) end = keep(i + 1, next);
    if (end < 0) {
      blanks++;
      i++;
      continue;
    }
    if (blanks > 0) out += " ".repeat(blanks);
    blanks = 0;
    out += body.slice(i, end + 1);
    i = end + 1;
  }
  return blanks > 0 ? out + " ".repeat(blanks) : out;
}

/**
 * Baseline call matcher — `name(` or `obj.method(` (also through optional
 * chaining / a non-null assertion, `obj?.method(`, `obj!.method(`, recorded as
 * `obj.method`) — applies to every language.
 */
const BASELINE_CALL_RE = /\b([a-zA-Z_]\w*(?:[?!]?\.[a-zA-Z_]\w*)?)\s*\(/g;

/**
 * Literal strings every match of `re` must contain, read once from its source: the mandatory characters of the
 * top-level concatenation (outside groups and classes, not quantified by `?`, `*` or `{`), joined where adjacent.
 * A line lacking one cannot match, so the search is skipped. Empty (no gate) for an alternation at the top level,
 * a case-insensitive pattern or any shape not understood. Pure in the pattern, so memoized on it.
 */
/** The global twin of each call pattern, shared by every body scan (see `globalOf`). */
const GLOBAL_PATTERNS = new WeakMap<RegExp, RegExp>();
/** Global twins a scan is inside right now. */
const GLOBALS_BUSY = new WeakSet<RegExp>();
const REQUIRED_LITERALS = new WeakMap<RegExp, readonly string[]>();
export function requiredLiterals(re: RegExp): readonly string[] {
  const known = REQUIRED_LITERALS.get(re);
  if (known) return known;
  const out = requiredLiteralsOf(re);
  REQUIRED_LITERALS.set(re, out);
  return out;
}

function requiredLiteralsOf(re: RegExp): readonly string[] {
  if (/[ivx]/.test(re.flags)) return [];
  const src = re.source;
  const runs: string[] = [];
  let run = "";
  const flush = (): void => {
    if (run) runs.push(run);
    run = "";
  };
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (c === "\\") {
      const n = src[i + 1];
      if (n === undefined) return [];
      i++;
      if (depth > 0) continue;
      if (n === "b" || n === "B") continue;
      // Escapes that read characters after them (`\k<n>`, `\u00e9`, `\x41`, `\cJ`, `\p{L}`, `\12`): not understood.
      if (/[kuxcpP0-9]/.test(n)) return [];
      if (/[\^$.*+?()[\]{}|\/-]/.test(n)) {
        const q = src[i + 1];
        if (q === "?" || q === "*" || q === "{") { flush(); continue; }
        run += n;
        if (q === "+") flush();
      } else flush();
      continue;
    }
    if (c === "[") {
      // A class: skip to its unescaped `]`.
      let k = i + 1;
      if (src[k] === "^") k++;
      if (src[k] === "]") k++;
      for (; k < src.length && src[k] !== "]"; k++) if (src[k] === "\\") k++;
      if (k >= src.length) return [];
      i = k;
      if (depth === 0) flush();
      continue;
    }
    if (c === "(") { if (depth === 0) flush(); depth++; continue; }
    if (c === ")") { depth--; if (depth < 0) return []; continue; }
    if (depth > 0) continue;
    if (c === "|" || c === "{") return [];
    if (c === "^" || c === "$") continue;
    if (c === "." || c === "?" || c === "*" || c === "+") { flush(); continue; }
    const q = src[i + 1];
    if (q === "?" || q === "*" || q === "{") { flush(); continue; }
    run += c;
    if (q === "+") flush();
  }
  flush();
  return runs;
}

/** What the reading of a call says beside its name, mostly of its receiver. A fact added here is copied to the row by `callRecorder` alone. */
export interface ReceiverFacts {
  /** The type a path names the call on (`Club::new` → `Club`), as a language's call pattern states it. */
  receiverType?: string;
  /** The registration a container lookup names (`Container.shared.repo()` → `repo`), as a call pattern states it. */
  receiverQualifier?: string;
  /** The name spells only the receiver's last names (`CallInfo.receiverCut`): `league.relegate` for `items[0].league.relegate(`. */
  receiverCut?: true;
  /** The receiver chain passes through an element read (`CallInfo.receiverIsElement`). */
  receiverIsElement?: true;
  /** The first name of the path was written after `self.` (`CallInfo.selfMember`). */
  selfMember?: true;
  /** `CallInfo.constructedReceiver`. */
  constructedReceiver?: true;
  /** The scan's name for a path named from an untyped head (`CallInfo.fallbackName`). */
  fallbackName?: string;
  /** The receiver type the fallback name is resolved with (`CallInfo.fallbackReceiverType`). */
  fallbackReceiverType?: string;
  /** The trait whose impl on the caller's own type is the fallback (`CallInfo.fallbackTrait`). */
  fallbackTrait?: string;
  /** A path call into a project module (`util::format()`): its leaf is no stdlib noise. */
  keepNoise?: true;
  /** What a binding nearer than another one of the receiver's name states (`CallExtractionHooks.nearerReceiver`): part of what tells two calls of one name apart. */
  nearer?: NearerReceiver;
  /** A bare name written through a namespace or template-id qualifier the name drops (`ns::format(…)`): never a bare call of the project's own function (`callRecorder` leaves a noise name of it out). */
  qualified?: true;
  /** A call written with a leading `::` (`CallInfo.globalScope`). */
  globalScope?: true;
  /** What the object the member is called on is as a value (`CallInfo.objectValue`). */
  objectValue?: string;
  /** The call hands the caller's construction on (`CallInfo.delegates`). */
  delegates?: true;
  /** The arguments the call passes, as the parse reads them; calls of one name differing in them are separate rows. */
  args?: CallArguments;
}

/** A call as a scan found it: its name, the name's last segment, where it starts, and what a pattern says of its receiver. */
export type CallRecorder = (
  name: string,
  shortName: string,
  line: number,
  column: number,
  receiver?: ReceiverFacts & { key?: string },
) => void;

/**
 * What a parser front end read of a call's arguments (`CallInfo.argCount` / `argKinds` / `templateArgs`). Calls of one
 * name that differ in them stay separate rows, since they may reach different overloads.
 */
export interface CallArguments {
  argCount: number;
  /** `CallInfo.argLists`. */
  lists?: number;
  /** `CallInfo.passesContext`. */
  passesContext?: true;
  argKinds?: string[];
  /** `CallInfo.conditionArgs`. */
  conditions?: number[];
  /** `CallInfo.reboundArgs`. */
  rebound?: number[];
  /** `CallInfo.argFrom`. */
  from?: CallInfo["argFrom"];
  /** `CallInfo.argLabels`. */
  argLabels?: string[];
  /** `CallInfo.trailingClosure`. */
  trailing?: true;
  /** `CallInfo.trailingLabels`. */
  trailingLabels?: string[];
  templateArgs?: string[];
  /**
   * Where the call sits when a variable argument may be another binding there (a `case` clause of a match: each clause binds
   * its own names): calls of one name and shape in different scopes stay separate rows. Read by the recorder, never output.
   */
  scope?: string;
  /** The count was read off tokens (`CallInfo.argCountApproximate`). */
  approximate?: true;
  /** `CallInfo.argPointee`. */
  pointee?: string;
  /** `CallInfo.argValues`. */
  values?: string;
}

/**
 * Records calls into `calls` the way a body scan does: a keyword is no call, each name is kept once (its
 * first occurrence), and a stdlib-noise name stays only as a member call held for its receiver's type. The
 * regex scan and an ANTLR front end's walk both record through this, so the two read calls by one rule.
 * Keywords are matched without regard to case (VB `If (`) unless the language's are not (`keywordsCaseSensitive`: a Go
 * `With(opts)` or `Not(x)` is a call, `with` and `not` are not).
 */
export function callRecorder(calls: CallInfo[], bareSelf = false, keywordsCaseSensitive = false): CallRecorder {
  const seen = new Set<string>();
  // The call kept under each name: one whose receiver a later occurrence spells only in part (`receiverCut`) is
  // marked, since the one record stands for both.
  const kept = new Map<string, CallInfo>();
  // The same, for a call held back as stdlib noise that states what its object is as a value.
  const heldWithObject = new Map<string, CallInfo>();
  return (name, shortName, line, column, receiver) => {
    // A pattern returns no name for a match that calls nothing (a CSS built-in).
    // A keyword names no call (`if (x)`); after a dot it is a member name (`cond.And(`, `p.then(`).
    if (!name || (!/[.:>]/.test(name) && (keywordsCaseSensitive ? CONTROL_FLOW_KEYWORDS.has(shortName) : isControlFlowKeyword(shortName)))) return;
    // Calls of one name with different keys stay separate (two templates rendered), and so do calls
    // of one name on types the name does not spell (`new.perform` on two classes a block constructs).
    // A name that spells the type exactly (`Club.save` on `Club`, `league::Club.save`) states it already; a name that
    // merely contains it (`ClubService.save` on `Club`) does not.
    const stated = receiver?.receiverType;
    const spelledReceiver = stated ? name.replace(/(?:\.|::|->)[^.:>]*$/, "") : "";
    const spells = (r: string): boolean => r === stated || r.endsWith(`.${stated}`) || r.endsWith(`::${stated}`) || r.endsWith(`->${stated}`);
    const unspelled = stated && name !== stated && !(spelledReceiver !== name && spells(spelledReceiver)) ? stated : undefined;
    // `self.coach.brief(` and `coach.brief(` are two calls: the first names the member, the second what the function binds.
    const scoped = (receiver?.key ? `${name}\0${receiver.key}` : unspelled ? `${name}\0${unspelled}` : name) + (receiver?.selfMember ? "\0self" : "") + (receiver?.constructedReceiver ? "\0new" : "") + (receiver?.nearer ? `\0nearer:${JSON.stringify(receiver.nearer)}` : "");
    // A bare name read off a receiver no name spells (`"lap".trimmed(`) is no `trimmed(`: neither states the other's receiver.
    const unnamed = receiver?.receiverCut && !receiver.qualified && name === shortName;
    // `::bind(…)` and `bind(…)` of one function are two calls: the global one answers only a global function.
    // A noise-named leaf behind a qualifier (`fmt::format(x)`) is no `format(x)`: the two never share a row, and the first never hides the second.
    const base = unnamed ? `${scoped}\0cut` : receiver?.globalScope ? `${scoped}\0::` : receiver?.qualified && CALL_NOISE.has(shortName) ? `${scoped}\0q` : scoped;
    const args = receiver?.args;
    const seenKey = args ? `${base}\0(${args.argCount}${args.templateArgs ? `<${args.templateArgs.join(",")}>` : ""}${args.approximate ? "~" : ""}:${args.argKinds?.join(",") ?? ""}${args.rebound ? `^${args.rebound.join(",")}` : ""}${args.from ? `<-${JSON.stringify(args.from)}` : ""}${args.argLabels ? `|${args.argLabels.join(",")}` : ""}${args.trailing ? `{${args.trailingLabels?.join(",") ?? ""}}` : ""}${args.values ? `=${args.values}` : ""}${args.conditions ? `?${args.conditions.join(",")}` : ""}${args.lists ? `)(${args.lists}${args.passesContext ? "c" : ""}` : ""})${args.scope ? `\0${args.scope}` : ""}` : base;
    const withArgs = (call: CallInfo): CallInfo => {
      if (args) {
        call.argCount = args.argCount;
        if (args.lists) call.argLists = args.lists;
        if (args.passesContext) call.passesContext = true;
        if (args.argKinds) call.argKinds = args.argKinds;
        if (args.conditions) call.conditionArgs = args.conditions;
        if (args.rebound) call.reboundArgs = args.rebound;
        if (args.from) call.argFrom = args.from;
        if (args.argLabels?.length) call.argLabels = args.argLabels;
        if (args.trailing) call.trailingClosure = true;
        if (args.trailingLabels?.length) call.trailingLabels = args.trailingLabels;
        if (args.templateArgs) call.templateArgs = args.templateArgs;
        if (args.pointee) call.argPointee = args.pointee;
        if (args.values) call.argValues = args.values;
        if (args.approximate) call.argCountApproximate = true;
      }
      return call;
    };
    if (seen.has(seenKey)) {
      const first = kept.get(seenKey);
      if (first && receiver?.receiverCut) first.receiverCut = true;
      if (first && (first.line !== line || first.column !== column)) noteFoldedCall(calls, line, column, first);
      // One row stands for both: what its object is as a value is stated only where the two agree.
      const stating = first ?? heldWithObject.get(seenKey);
      if (stating?.objectValue && stating.objectValue !== receiver?.objectValue) delete stating.objectValue;
      return;
    }
    seen.add(seenKey);
    // What the pattern says of the receiver, on a call kept or held back.
    const flagged = (call: CallInfo): CallInfo => {
      if (receiver?.receiverCut) call.receiverCut = true;
      if (receiver?.receiverIsElement) call.receiverIsElement = true;
      if (receiver?.selfMember) call.selfMember = true;
      if (receiver?.constructedReceiver) call.constructedReceiver = true;
      if (receiver?.fallbackName) call.fallbackName = receiver.fallbackName;
      if (receiver?.fallbackReceiverType) call.fallbackReceiverType = receiver.fallbackReceiverType;
      if (receiver?.fallbackTrait) call.fallbackTrait = receiver.fallbackTrait;
      if (receiver?.globalScope) call.globalScope = true;
      if (receiver?.objectValue) call.objectValue = receiver.objectValue;
      if (receiver?.delegates) call.delegates = true;
      if (receiver?.nearer) stateNearerReceiver(call, receiver.nearer);
      return call;
    };
    const keep = (call: CallInfo): void => {
      flagged(call);
      kept.set(seenKey, call);
      calls.push(call);
    };
    if (receiver?.key) {
      keep(withArgs({ name, kind: "internal", target: null, line, column, key: receiver.key }));
      return;
    }
    if (receiver?.receiverType || receiver?.receiverQualifier) {
      const call: CallInfo = { name, kind: "internal", target: null, line, column };
      if (receiver.receiverType) call.receiverType = receiver.receiverType;
      if (receiver.receiverQualifier) call.receiverQualifier = receiver.receiverQualifier;
      keep(withArgs(call));
      return;
    }
    // A path through a project's module (`util::format()`) names its function: the leaf is no stdlib noise.
    if (CALL_NOISE.has(shortName) && !receiver?.keepNoise) {
      // Written through a qualifier the name drops (`ns::format(…)`): no bare call, held for no one.
      if (receiver?.qualified) return;
      // `repo.delete(id)` on a declared repository is a project call, not
      // stdlib noise — held back until the receiver's type is known (see
      // `holdNoiseCall`). A bare `delete(x)` / `print(x)` is held too: it comes back only as a member of the type
      // that declares that name (`restoreTypedReceiverCalls`), so a suite's `format(…)` helper keeps its callers.
      const held = flagged(withArgs({ name, kind: "internal", target: null, line, column }));
      if (bareSelf && !/[.:>]/.test(name) && !held.globalScope) held.bareSelf = true;
      if (held.objectValue) heldWithObject.set(seenKey, held);
      (name.includes(".") ? holdNoiseCall : holdBareNoiseCall)(calls, held);
      return;
    }
    keep(withArgs({ name, kind: "internal", target: null, line, column }));
  };
}

/** The text after line `i`, each line behind its line break, cut at `max` characters. */
export function textAfterLine(lines: readonly string[], i: number, max: number): string {
  let text = "";
  for (let k = i + 1; k < lines.length && text.length < max; k++) text += `\n${lines[k]!.slice(0, max)}`;
  return text.slice(0, max);
}

/** A line that a text goes on with: where it starts in the text, and the row and column that this is. */
interface JoinedLine {
  start: number;
  row: number;
  column: number;
}

/** How many lines a `.` joins at the most (`CallPattern.memberCalls`): what follows is read as a text of its own. */
const JOINED_LINES = 100;

/** Where the `.` stands that the name at `at` is a member behind, or -1: a range (`0..total(3)`) selects none. */
function memberDot(line: string, at: number): number {
  let k = at - 1;
  while (k >= 0 && (line[k] === " " || line[k] === "\t")) k--;
  return k >= 0 && line[k] === "." && line[k - 1] !== "." ? k : -1;
}

/** Whether a member goes on behind the text: its last sign is a `.` that is no range and ends no number (`2.`, but `pair.0.`). */
function endsWithDot(code: string): boolean {
  let k = code.length - 1;
  while (k >= 0 && code[k]!.trim() === "") k--;
  if (k < 0 || code[k] !== "." || code[k - 1] === ".") return false;
  let head = k;
  while (head > 0 && /\w/.test(code[head - 1]!)) head--;
  return !/\d/.test(code[head]!) || (code[head - 1] === "." && code[head - 2] !== ".");
}

/** How many lines a struct literal before a `.` is looked for in. */
const LITERAL_LINES = 1000;

/** What opens a block after a value, as the text before that value: `match KIND {`, `if size == LIMIT {`. */
const BLOCK_HEAD = /\b(?:match|if|while|for)\b[^(\[{};]*$/;

/** The type of the struct literal that ends right before column `to` of line `row` (`Kit {⏎size: 3⏎}`), if one does. */
function literalTypeBefore(lines: readonly string[], row: number, to: number, commentPrefixes: readonly string[]): string | undefined {
  let depth = 0;
  for (let i = row; i >= 0 && row - i < LITERAL_LINES; i--) {
    const line = blankStringLiterals(lines[i]!, commentPrefixes);
    for (let k = (i === row ? to : line.length) - 1; k >= 0; k--) {
      if (line[k] === "}") depth++;
      else if (line[k] === "{" && --depth === 0) {
        const name = /\b([A-Z]\w*)$/.exec(line.slice(0, k).trimEnd());
        return name && !BLOCK_HEAD.test(line.slice(0, name.index)) ? name[1] : undefined;
      }
      else if (depth === 0 && line[k]!.trim() !== "") return undefined;
    }
  }
  return undefined;
}

/**
 * Extract function calls from a body region using regex. `inline` adds the
 * text of a declaration line from `column` on — a one-line body.
 */
export function extractCallsFromBody(
  lines: string[],
  startLine: number,
  endLine: number,
  commentPrefixes: string[],
  extraCallPatterns: CallPattern[] = [],
  inline?: { line: number; column: number },
  /** The language writes a member call without a receiver (`RegexLangSpec.bareCallsAreSelf`): a bare noise-named call states `bareSelf`. */
  bareSelf?: boolean,
  /** The language's keywords are written in one case (`RegexLangSpec.keywordsCaseSensitive`): a name of another case is a call. */
  keywordsCaseSensitive?: boolean,
): CallInfo[] {
  const calls: CallInfo[] = [];
  const add = callRecorder(calls, bareSelf, keywordsCaseSensitive);
  const noBaseline = extraCallPatterns.some((cp) => cp.replacesBaseline);
  const leafClaims = extraCallPatterns.flatMap((cp) => (cp.claimsLeafAt ? [cp.claimsLeafAt] : []));
  const baselineArguments = extraCallPatterns.find((cp) => cp.baselineArguments)?.baselineArguments;
  const argumentsAt = extraCallPatterns.find((cp) => cp.argumentsAt)?.argumentsAt;
  // Each pattern as a global one, made once per pattern and not once a body or a line: a search that runs to its
  // end leaves the pattern where the next line starts, so `lastIndex` is reset at every use. A pattern's
  // `buildName` that re-enters this scan (the global one is busy) gets a private copy.
  const globalOf = (k: number): RegExp => {
    const cp = extraCallPatterns[k]!;
    let re = GLOBAL_PATTERNS.get(cp.pattern);
    if (!re) {
      re = new RegExp(cp.pattern.source, cp.pattern.flags.includes("g") ? cp.pattern.flags : cp.pattern.flags + "g");
      GLOBAL_PATTERNS.set(cp.pattern, re);
    }
    if (GLOBALS_BUSY.has(re)) re = new RegExp(re.source, re.flags);
    re.lastIndex = 0;
    return re;
  };

  const needs = extraCallPatterns.map((cp) => requiredLiterals(cp.pattern));
  const members = extraCallPatterns.find((cp) => cp.memberCalls)?.memberCalls;
  /** Reads a text that starts at column `offset` of line `i`, `line` with its strings blanked, and goes on with the lines `joined`. */
  const scanText = (raw: string, line: string, i: number, offset: number, joined: readonly JoinedLine[] = []): void => {
    const following: FollowingText = (max) => textAfterLine(lines, joined.at(-1)?.row ?? i, max);
    const placeOf = (at: number): { row: number; column: number } => {
      let k = joined.length - 1;
      while (k >= 0 && joined[k]!.start > at) k--;
      const on = joined[k];
      return on ? { row: on.row, column: at - on.start + on.column } : { row: i, column: at + offset };
    };
    const argumentsOf = (open: number, before?: string): CallArguments | null | undefined => {
      if (!argumentsAt) return undefined;
      const { row, column } = placeOf(open);
      return argumentsAt(lines, row, column + 1, before);
    };
    // Text a language pattern already read as a call (`CommentView::read(`).
    const matched: Array<[number, number]> = [];
    // Language-specific call patterns first (they produce more-qualified names)
    for (let k = 0; k < extraCallPatterns.length; k++) {
      const cp = extraCallPatterns[k]!;
      if (cp.notAfter && offset === 0 && i > 0 && cp.notAfter.test(blankStringLiterals(lines[i - 1] ?? "", commentPrefixes))) continue;
      const need = needs[k]!;
      let missing = false;
      for (let n = 0; n < need.length; n++) if (!line.includes(need[n]!)) { missing = true; break; }
      if (missing) continue;
      const re = globalOf(k);
      const shared = GLOBAL_PATTERNS.get(cp.pattern) === re;
      if (shared) GLOBALS_BUSY.add(re);
      try {
        let pm: RegExpExecArray | null;
        while ((pm = re.exec(line)) !== null) {
          const built = cp.buildName(pm, raw, following);
          const args = built.args ?? (built.name && pm[0].endsWith("(") ? argumentsOf(pm.index + pm[0].length - 1) : undefined);
          const at = placeOf(pm.index + (built.nameAt ?? 0));
          add(built.name, built.leafName, at.row + 1, at.column, args ? { ...built, args } : built);
          // What a chain passes is none of its names: the calls in there are read as ever.
          if (cp.memberCalls) {
            re.lastIndex = pm.index + 1;
            continue;
          }
          if (built.name) matched.push([pm.index, pm.index + pm[0].length]);
          if (pm[0].length === 0) re.lastIndex++;
        }
      } finally {
        if (shared) GLOBALS_BUSY.delete(re);
      }
    }

    // Baseline: `name(` or `obj.method(`
    if (noBaseline || !line.includes("(")) return;
    let m: RegExpExecArray | null;
    BASELINE_CALL_RE.lastIndex = 0;
    while ((m = BASELINE_CALL_RE.exec(line)) !== null) {
      // `make().bar(` / `items[0].bar(`: the receiver is a call or index
      // result the baseline cannot name — recording a bare `bar` would let a
      // same-named function capture it. (A language call pattern that types
      // the receiver records it instead.)
      if (m.index >= 2 && line[m.index - 1] === "." && /[)\]]/.test(line[m.index - 2]!)) continue;
      // A noise-named leaf of a path through a type (`<[u8]>::len(self)`, `Vec::<u8>::new()`) is that type's member, never a bare call.
      if (m.index >= 3 && CALL_NOISE.has(m[1]) && line.startsWith(">::", m.index - 3)) continue;
      // A leaf a language pattern reads itself (`CallPattern.claimsLeafAt`: Rust's qualified-self path).
      if (leafClaims.length > 0 && leafClaims.some((claims) => claims(line, m!.index))) continue;
      // A name behind a path is a part of it, also where no pattern could read the path (`<T as Ranked<(A, B)>>::rank(`).
      if (members && line.startsWith("::", m.index - 2)) continue;
      const at = placeOf(m.index);
      const dot = members && !m[1].includes(".") ? memberDot(line, m.index) : -1;
      if (dot >= 0) {
        const before = placeOf(dot);
        const type = members!.literals && literalTypeBefore(lines, before.row, before.column, commentPrefixes);
        if (type) add(`${type}.${m[1]}`, m[1], at.row + 1, at.column, { receiverType: type });
        continue;
      }
      // The member half of a path a language pattern recorded whole
      // (`read` of `CommentView::read(`, `Club` of Dart's `make$Club(`): a bare `read` would let any
      // same-named function capture it.
      if (m.index > 0 && /[.:$]/.test(line[m.index - 1]!) && matched.some(([a, b]) => m!.index > a && m!.index < b)) continue;
      const name = m[1].replace(/[?!]\./, ".");
      const shortName = name.includes(".") ? name.split(".").pop()! : name;
      // `club.league.relegate(` read from `league`: the receiver goes on before the name the match starts with.
      // A path from the object's own head (`self.repo.find(`, `Self.registry.remove(`) is the own member's, as the
      // parsers name it: no cut.
      const ownHead = /(?:^|[^\w$.])(?:self|this|Self)\s*\.$/.test(line.slice(0, m.index));
      const cut = name.includes(".") && m.index > 0 && line[m.index - 1] === "." && !ownHead;
      const args = baselineArguments?.(raw, m.index + m[0].length, following)
        ?? argumentsOf(m.index + m[0].length - 1, name.includes(".") ? undefined : line.slice(Math.max(0, m.index - 8), m.index));
      add(name, shortName, at.row + 1, at.column, cut || args ? { ...(cut ? { receiverCut: true } : {}), ...(args ? { args } : {}) } : undefined);
    }
  };

  let text: { raw: string; code: string; row: number; offset: number; joined: JoinedLine[] } | undefined;
  const flush = (): void => {
    if (text) scanText(text.raw, text.code, text.row, text.offset, text.joined);
    text = undefined;
  };
  const scanLine = (raw: string, row: number, offset: number): void => {
    const code = blankStringLiterals(raw, commentPrefixes);
    if (!members) return scanText(raw, code, row, offset);
    const head = code.search(/\S/);
    if (head < 0) return;
    if (text && text.joined.length + 1 < JOINED_LINES && (/^\.(?!\.)/.test(code.slice(head, head + 2)) || endsWithDot(text.code))) {
      const start = text.code.trimEnd().length;
      text.joined.push({ start, row, column: head + offset });
      text.raw = text.raw.slice(0, start) + raw.slice(head);
      text.code = text.code.slice(0, start) + code.slice(head);
      return;
    }
    flush();
    text = { raw, code, row, offset, joined: [] };
  };

  if (inline && !isCommentLine(lines[inline.line] ?? "", commentPrefixes)) {
    scanLine((lines[inline.line] ?? "").slice(inline.column), inline.line, inline.column);
  }
  for (let i = startLine; i < Math.min(endLine, lines.length); i++) {
    const line = lines[i];
    if (isCommentLine(line, commentPrefixes)) continue;
    scanLine(line, i, 0);
  }
  flush();
  return calls;
}

/**
 * Methods declared on a one-line class's own header line, after its `{`:
 * each function pattern match starts a method whose body runs to the next
 * match (or the line's end), and whose calls are read from that span.
 */
export function headerLineMethods(line: string, row: number, spec: RegexLangSpec): FunctionInfo[] {
  const open = line.indexOf("{");
  if (open < 0) return [];
  const starts: Array<{ at: number; to?: number; name: string; pat: (typeof spec.functionPatterns)[number] }> = [];
  for (let from = open + 1; from < line.length; ) {
    let best: { at: number; end: number; name: string; pat: (typeof spec.functionPatterns)[number] } | null = null;
    for (const pat of spec.functionPatterns) {
      const m = line.slice(from).match(pat.pattern);
      if (!m || !m[1] || isControlFlowKeyword(m[1]) || m.index === undefined) continue;
      const at = from + m.index;
      if (!best || at < best.at) best = { at, end: at + m[0].length, name: m[1], pat };
    }
    if (!best) break;
    starts.push(best);
    from = best.end;
  }
  // A field in front of a method (`First actions; void Work() {}`) hides it from a line-anchored pattern: read each
  // member declaration on its own.
  if (spec.splitHeaderLineMembers) {
    const bySegment: typeof starts = [];
    for (const seg of headerLineSegments(line, open + 1)) {
      const text = line.slice(seg.from, seg.to);
      let hit: { at: number; name: string; pat: (typeof spec.functionPatterns)[number] } | null = null;
      for (const pat of spec.functionPatterns) {
        const m = text.match(pat.pattern);
        if (!m || !m[1] || isControlFlowKeyword(m[1]) || m.index === undefined) continue;
        const at = seg.from + m.index;
        if (!hit || at < hit.at) hit = { at, name: m[1], pat };
      }
      if (hit) bySegment.push({ ...hit, to: seg.to });
    }
    if (bySegment.length >= starts.length) starts.splice(0, starts.length, ...bySegment);
  }
  return starts.map((s, k) => {
    const segment = line.slice(s.at, s.to ?? starts[k + 1]?.at ?? line.length);
    const inline = (spec.inlineBodyColumn ?? inlineBodyColumn)(segment, segment.indexOf(s.name) + s.name.length);
    const calls = inline >= 0
      ? extractCallsFromBody([segment], 1, 1, spec.lineCommentPrefixes, spec.callPatterns, { line: 0, column: inline }, spec.bareCallsAreSelf, spec.keywordsCaseSensitive).map((c) => ({ ...c, line: row + 1 }))
      : [];
    return {
      name: s.name,
      params: extractParamsFromDeclaration([segment], 0, s.name, spec.parseParam, false, false, undefined, spec.splitParams),
      returnType: spec.parseReturnType?.(segment) ?? null,
      isAsync: s.pat.isAsync?.(segment) ?? false,
      isExported: s.pat.isExported?.(segment, s.name) ?? true,
      decorators: [],
      calls,
      line: row + 1,
      endLine: row + 1,
    };
  });
}

/**
 * The member declarations of a class body written on one line, from just after its `{`: each ends at a top-level
 * `;` or at the `}` that closes a body opened inside it (`void Work() {}`), and the cut stops at the class's own
 * closing `}`. Offsets are into `line`.
 */
export function headerLineSegments(rawLine: string, from: number): Array<{ from: number; to: number }> {
  return scanHeaderLine(rawLine, from).segments;
}

/** Where a one-line class body's own closing `}` ends (the offset just past it), or -1 when the line does not close it. */
export function headerLineClose(rawLine: string, from: number): number {
  return scanHeaderLine(rawLine, from).close;
}

function scanHeaderLine(rawLine: string, from: number): { segments: Array<{ from: number; to: number }>; close: number } {
  const out: Array<{ from: number; to: number }> = [];
  // A `;` or `}` inside a string literal or a trailing comment cuts nothing (same length, so offsets hold).
  const line = blankStringLiterals(rawLine, ["//"]);
  let depth = 0;
  let parens = 0;
  let start = from;
  let close = -1;
  for (let k = from; k < line.length; k++) {
    const ch = line[k];
    if (ch === "(" || ch === "[") parens++;
    else if (ch === ")" || ch === "]") parens = Math.max(0, parens - 1);
    else if (ch === "{") depth++;
    else if (ch === "}") {
      if (depth === 0) { close = k + 1; break; }
      depth--;
      if (depth === 0 && parens === 0) { out.push({ from: start, to: k + 1 }); start = k + 1; }
    } else if (ch === ";" && depth === 0 && parens === 0) { out.push({ from: start, to: k + 1 }); start = k + 1; }
  }
  return { segments: out, close };
}

/** A compile-time conditional: its directive lines `start`…`end` and the live arms between them (0-based, inclusive). */
export interface ConditionalBlock {
  start: number;
  end: number;
  arms: ReadonlyArray<readonly [number, number]>;
}
