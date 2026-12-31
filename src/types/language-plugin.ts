import type { Node, Tree } from "web-tree-sitter";
import type {
  ClassInfo,
  ComponentLaunch,
  EntryPointInfo,
  Language,
  SecurityCategory,
  SecuritySeverity,
  SecurityIssue,
  TypeReference,
  InteractiveElementInfo,
  SubComponentInfo,
  CustomElementDef,
  GlobalMemberDef,
  EventInfo,
  ImportInfo,
  ExportInfo,
  FileAnalysis,
  FunctionInfo,
  PackageCategory,
  ExternalPackage,
  PackageEcosystem,
  PathArgCall,
  StoreShapes,
  Instantiation,
  CallBaseRef,
  HttpClientRegistration,
  ProxyRule,
  GeneratedClientConfig,
  MigrationInfo,
  CallInfo,
  DeclarationSpan,
  ValueBinding,
  ValueFlowFact,
  SymbolLink,
  DeclaredReceiver,
} from "./analysis.js";
import type { ProjectInfo } from "./plugin.js";
import type { RouteExtractor } from "../extractors/routes/base.js";
import type { DataSourceExtractor } from "../extractors/data-sources/base.js";
import type { DataMutationExtractor } from "../extractors/data-mutations/base.js";
import type { EntityExtractor } from "../extractors/entities/base.js";
import type { FunctionClassExtractor } from "../extractors/functions-classes/base.js";
import type { ImportExportExtractor } from "../extractors/imports-exports/base.js";
import type { DispatchResolver } from "../extractors/dispatch/base.js";
import type { RouteResolver } from "../extractors/route-resolvers/base.js";

/**
 * Framework-detection rule contributed by a language plugin for the ecosystem
 * it owns. Evaluated against the `ProjectInfo` gathered at each project /
 * sub-project root (manifest contents, file-extension sample, marker files) —
 * the core detector stays deliberately generic while plugins own the
 * framework-specific knowledge, exactly like `knownPackages`. Rule ids must be
 * unique across ALL plugins (asserted at registry build time).
 */
/** What `AstExtractorHooks.fileRoutes` reads: the file's place and what was extracted from it. */
export interface FileRouteInput {
  /** The file's path relative to its own sub-project's root (an Expo app in `mobile/` routes `mobile/app/x.tsx` as `app/x.tsx`). */
  relativePath: string;
  /** That sub-project's frameworks. */
  frameworkIds: string[];
  /** The file on disk, for a config read beside it. */
  absolutePath: string;
  analysis: FileAnalysis;
  /** The text parsed (after the plugin's preprocess). */
  sourceText: string;
  /** The text as written. */
  rawSource: string;
}

/** What a plugin's project pass is handed besides the analyses (`LanguagePluginMeta.projectPasses`). */
export interface ProjectPassContext {
  /** The analysis root, absolute. */
  projectRoot: string;
  /** Every sub-project's root, relative to `projectRoot` (`""` for the root itself). */
  subProjectRoots: readonly string[];
  /**
   * Symbol links the pass wants appended after `linkProject` (C++ header ↔ definition).
   * Core dedups them with the linker's edges. Omit when the pass adds no links.
   * Cross-file joins stay here — never rewrite per-file JSON from a pass (a content-hash cache
   * would go stale when another file moves).
   */
  pendingLinks?: SymbolLink[];
  /** Which screen opens which, where only the pass can tell: both screens named (`ComponentLaunch.sourceScreen`). */
  launches?: ComponentLaunch[];
}

/** One project pass (`LanguagePluginMeta.projectPasses`). */
export interface ProjectPass {
  /** What `analyze --verbose` prints before the count the pass returns (`file-based routes`). */
  label: string;
  run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number>;
}

export interface FrameworkRule {
  id: string;
  name: string;
  check: (info: ProjectInfo) => boolean;
  /** Human-readable evidence string surfaced in the report ("package.json dependency"). */
  detectedVia: string;
}

/** A dependency as a manifest declares it — core adds its `category`. */
export type DeclaredPackage = Omit<ExternalPackage, "category"> & {
  /**
   * What the dependency's key stands for where the manifest says it is another package of this repository: a directory
   * relative to the manifest (Cargo `path = "../kit"`, npm `link:../kit`) or the package's own name (npm
   * `workspace:kit@*`). A renamed package of the registry states none. Read by `markLocalPackages`, never written out.
   */
  standsFor?: { package?: string; path?: string };
};

/** A directory above a manifest, for the lock a workspace root keeps for its members. */
export interface ManifestAncestor {
  /** The manifest's directory relative to this one (posix; `packages/engine`). */
  below: string;
  /** A file in this directory (null when absent) — read once per run, however many members ask. */
  read(name: string): Promise<string | null>;
  /** `build()`'s result for `key` in this directory, built once per run: a parse every member of the workspace repeats on the same text. */
  memo<T>(key: string, build: () => T): T;
}

/** Where one manifest file sits, for its parser. */
export interface ManifestFileContext {
  /** Path relative to the PROJECT root — what `ExternalPackage.declaredIn` records. */
  declaredIn: string;
  /** Path relative to the root being scanned (the analyzed root or a sub-project's). */
  path: string;
  /** Another file in the manifest's own directory (`Gemfile.lock` beside `Gemfile`); null when absent. */
  readSibling(name: string): Promise<string | null>;
  /**
   * A file at `relativePath` from the manifest's directory or the nearest one above it inside
   * the project (a module's build file reading the build's `gradle/libs.versions.toml`).
   */
  readAbove?(relativePath: string): Promise<string | null>;
  /**
   * The directories above the manifest's, nearest first, up to the project root. `below` is the manifest's directory
   * relative to that one (posix; `packages/engine`), `read` a file in it (null when absent). For a lock a workspace
   * root keeps for its members.
   */
  ancestors?(): ManifestAncestor[];
}

/** One manifest format of a package manager, read at the analyzed root and at every sub-project root. */
export interface PackageManifestSpec {
  /**
   * File names at the root, read in order (`package.json`); with `glob`, glob
   * patterns under it for a format spread over many files (`**\/*.csproj`).
   */
  files: readonly string[];
  /** Read only the first of `files` that exists (`build.gradle.kts`, else `build.gradle`). */
  firstOnly?: boolean;
  /** `files` are globs read at most `deep`-1 directories below the root (see `core/glob.ts`), at most `limit` files. */
  glob?: { deep: number; limit: number };
  parse(text: string, file: ManifestFileContext): DeclaredPackage[] | Promise<DeclaredPackage[]>;
  /**
   * The package this manifest itself declares (Cargo `[package] name`, go.mod
   * `module`, package.json `name`, a pom's `groupId:artifactId`), when the
   * format has one: what a sibling sub-project imports it by, and what another
   * repository depends on it by. Read at each sub-project root into
   * `SubProject.packageName`; the linker treats an import naming it as an
   * import of that sub-project. For a `glob` format only the ONE matching file
   * directly at the root is read (a project's `.csproj`). `file` reaches the
   * files a name is inherited from (a Gradle build's `group` set by the root
   * build's `allprojects`).
   */
  selfName?(text: string, file: SelfNameContext): string | null | Promise<string | null>;
  /**
   * Namespaces the build imports into every source file of the project
   * without an import in the file (MSBuild `<Using Include="X" />`, also from
   * the nearest `Directory.Build.props`). Read like `selfName` — for a `glob`
   * format, the files directly at the project root — into
   * `SubProject.implicitImports`.
   */
  projectImports?(text: string, file: SelfNameContext): string[] | Promise<string[]>;
  /**
   * The namespace the build puts in front of every one the project's sources declare (Visual Basic's
   * `<RootNamespace>`), null where it adds none. Read like `projectImports`, into `SubProject.rootNamespaces`.
   */
  rootNamespace?(text: string, file: SelfNameContext): string | null;
  /**
   * Packages the manifest maps to a directory of this repository instead of a
   * download (go.mod `replace example.com/kit => ./kit`): `path` relative to
   * the manifest's directory. Recorded on `SubProject.packages` with that root.
   */
  localPackages?(text: string): Array<{ name: string; path: string }>;
  /**
   * The packages the manifest requires from outside the repository (go.mod `require`). Core keeps those whose name
   * starts with the sub-project's own package name followed by the ecosystem's separator (`prefixMatch`) into
   * `SubProject.requiredPackages`: a vanity host serves the project and its libraries under one path.
   */
  requiredPackages?(text: string): string[];
  /**
   * The sibling projects of this repository the manifest declares it builds
   * against (`<ProjectReference Include="..\\Core\\Core.csproj" />`, Gradle
   * `project(':core')`): directories, not packages. Read like `projectImports`
   * into `SubProject.references`; the linker uses them only to tell two
   * same-named definitions apart.
   */
  projectReferences?(text: string, file: SelfNameContext): ProjectReference[];
  /**
   * The sub-projects the manifest itself declares by directory (an sbt build's
   * `lazy val api = (project in file("api"))`), which have no manifest of their
   * own: core makes each a sub-project, and its `references` name the others
   * by their `name`. Read at every directory holding one of `files`.
   */
  declaredProjects?(text: string): DeclaredProject[];
}

/** One sub-project a build file declares (`PackageManifestSpec.declaredProjects`). */
export interface DeclaredProject {
  name: string;
  /** Directory, posix, relative to the build file's; `.` for the build's own. */
  path: string;
  /** Names of declared projects it depends on or aggregates. */
  references: string[];
}

/** One declared sibling project (`PackageManifestSpec.projectReferences`). */
export interface ProjectReference {
  /** Directory of the referenced project, posix, relative to the manifest's directory (or to `anchor`'s). */
  path: string;
  /**
   * Resolve `path` from the nearest directory, the manifest's own upward, that
   * holds one of these files (a Gradle build's `settings.gradle`) — the build
   * root a project path is written from.
   */
  anchor?: readonly string[];
  /** The path is spelled loosely (a type-safe accessor `projects.clubCore` for `club-core`): compare without case and separators. */
  loose?: boolean;
  /**
   * The reference names a package instead of a directory (`"@league/core": "workspace:*"`): it resolves to the ONE
   * sub-project of the same ecosystem whose manifest declares that name (`path` is ignored; two such, none, itself: no reference).
   */
  package?: string;
}

/** Where a manifest read for its own name sits (`PackageManifestSpec.selfName`). */
export interface SelfNameContext {
  /** The manifest's file name (`Cars.Api.csproj`). */
  fileName: string;
  /** The name of the directory holding it; null at the root of the analysis, whose directory name is the checkout's, not the project's. */
  dirName: string | null;
  /** Another file in the manifest's own directory; null when absent. */
  readSibling(name: string): Promise<string | null>;
  /** Every copy of `name` from the manifest's PARENT directory up to the analysis root, nearest first. */
  readAncestors(name: string): Promise<string[]>;
}

/** A package of this repository by the name its importers write: its manifest's own name and the directory it is rooted at. */
export interface PackageRoot {
  name: string;
  /** Directory from the analysis root, posix, `""` for the root itself. */
  root: string;
  /**
   * A module the manifest requires that sits under the sub-project's own package name (go.mod `module example.com`,
   * `require example.com/kitlib`): a download, no directory of this repository. Only a plugin's `packageDirectory`
   * rule reads it; a package of the repository with the same name wins.
   */
  external?: true;
}

/**
 * How a language's programs are configured to reach other services. Pure data
 * and pure functions: it lives on the static manifest, so it must not import
 * the plugin body.
 */
export interface ServiceConfigSpec {
  /** Configuration files read at each sub-project root. */
  sources?: readonly ConfigSourceSpec[];
  /**
   * Configuration files that declare forwarding rules (Angular `proxy.conf.json`,
   * YARP `ReverseProxy` in appsettings, `ocelot.json`), read at each root.
   */
  proxySources?: readonly ProxySourceSpec[];
  /**
   * A base expression as written (`process.env.ORDERS_URL`,
   * `_config["Services:Orders"]`, `os.environ["X"]`) → what it reads; null when
   * it reads nothing this language knows as configuration.
   */
  baseRefOf?(expr: string): CallBaseRef | null;
  /**
   * The environment variables that set configuration key `key` at runtime —
   * .NET `Services:Orders` ← `Services__Orders`, Spring `orders.url` ←
   * `ORDERS_URL`. Matched case-insensitively. Default: none (an env ref is
   * looked up by its own name only).
   */
  envNamesFor?(key: string): string[];
  /**
   * The canonical form of a configuration key, so differently spelled keys that the framework binds as one
   * (`league.match-day`, `league.matchDay`) compare equal when a read is joined to the key a file sets.
   * Default: keys compare as written.
   */
  normalizeKey?(key: string): string;
  /**
   * The base every route this language serves in a project is mounted under,
   * as the project's own configuration (read through `sources`, every entry —
   * not only addresses) states it: Spring `server.servlet.context-path`,
   * `spring.webflux.base-path`. Profile-specific values never decide it. Null
   * when nothing sets one, or the files disagree. Core prefixes the project's
   * complete API routes of this language with it.
   */
  routeBaseOf?(entries: ReadonlyArray<ConfigEntry & { file: string }>): RouteBase | null;
}

/** A configured base the routes of a project are served under (see `ServiceConfigSpec.routeBaseOf`). */
export interface RouteBase {
  /** `/league`: leading slash, no trailing one. */
  path: string;
  /** The key(s) that set it, as written (`server.servlet.context-path`). */
  key: string;
  /** Project-relative posix path of the file stating it. */
  file: string;
  line?: number;
}

/** One proxy-rule file format: where it sits under a project root, and how to read it. */
export interface ProxySourceSpec {
  files: readonly string[];
  glob?: { deep: number; limit: number };
  /** The forwarding rules the file declares; `file` is filled in by core. */
  parse(text: string, path: string): Array<Omit<ProxyRule, "file">>;
}

/** One configuration file format: where it sits under a project root, and how to read it. */
export interface ConfigSourceSpec {
  /** File names, or globs with `glob`, relative to the root (`appsettings.json`, `appsettings.*.json`). */
  files: readonly string[];
  glob?: { deep: number; limit: number };
  /** Every key → string value the file sets. Core keeps only URL-shaped values and drops the rest unread. */
  parse(text: string, path: string): ConfigEntry[];
  /**
   * The file states keys other code reads, never addresses (Terraform `*.tfvars`): it joins readers
   * (`DataSourceInfo.configRead`) and is never read as a service address.
   */
  keysOnly?: boolean;
}

/** A configuration value as a file states it. */
export interface ConfigEntry {
  key: string;
  value: string;
  line?: number;
  /** Environment profile the value applies to (`Development`, from `appsettings.Development.json`). */
  profile?: string;
  /** A test profile: it never decides where production calls go. */
  test?: boolean;
  /**
   * Environment variables that override this key, as the config file names
   * them (`env('LEAGUE_API_URL', …)`). Added to what `envNamesFor` derives.
   */
  envNames?: string[];
  /** An environment variable the profile sets (launchSettings `environmentVariables`), not a configuration key. */
  env?: boolean;
  /** A URL the project itself listens on (`applicationUrl`, Kestrel `Urls`), not one it calls. */
  listen?: boolean;
  /**
   * The name the project registers under in service discovery (Spring
   * `spring.application.name`): other services reach it by that name. Kept
   * though it is no URL.
   */
  serviceName?: boolean;
}

/**
 * A package manager a plugin owns: the manifests declaring its packages, and
 * how a source import names one of them. The inventory reads every
 * registered manifest whether or not a file of the plugin's language was
 * found (a `requirements.txt` beside no Python is still a declaration), which
 * is why this lives on the STATIC manifest. Two plugins may contribute
 * manifests to one ecosystem (Maven: Java's `pom.xml`, Scala's `build.sbt`);
 * only one of them says how imports match it.
 */
export interface PackageManagerSpec {
  ecosystem: PackageEcosystem;
  manifests: readonly PackageManifestSpec[];
  /**
   * The ecosystem whose registry this manager's names resolve from, when it is
   * another's (Gradle reads Maven repositories): a name it publishes or depends
   * on is the same package as that ecosystem's. Default: its own.
   */
  registry?: PackageEcosystem;
  /**
   * Import source as written → the key packages are matched on (`@scope/pkg`
   * of `@scope/pkg/sub`); null when the import names no package (a relative
   * path, the stdlib). Unset: an import never names a package of this
   * ecosystem (Maven — a Java package is not an artifact), so usage stays
   * unknown.
   */
  importKey?(source: string): string | null;
  /** Declared package name → the key `importKey` produces for it (default: lowercased). */
  packageKey?(name: string): string;
  /**
   * An import key also reaches a package whose key it extends past
   * `separator` (`gorm.io/gorm/clause` → `gorm.io/gorm`) — and, `bidirectional`,
   * one that extends it (namespace `Microsoft.Extensions` ↔ package
   * `Microsoft.Extensions.Http`). Default: equal keys only.
   */
  prefixMatch?: { separator: string; bidirectional?: boolean };
  /**
   * Every import of a package is visible in source (npm, Go, Cargo, pub): a
   * declared package nothing imports is reported unused. Otherwise usage is
   * positive-only — a miss stays unknown.
   */
  assertsUnused?: boolean;
  /**
   * The import key whose use implies this package is used too (`@types/react`
   * → `react`, `@types/babel__core` → `@babel/core`); null when none.
   */
  impliedBy?(name: string): string | null;
  /**
   * Import keys resolved to their package through what the package manager
   * INSTALLED (Composer's `vendor/composer/installed.json` lists each
   * package's autoload namespaces): `load` reads a root's metadata into import
   * key → package name; an import reaches the package owning its longest key,
   * equal or extended past `separator`.
   */
  installedOwners?: {
    separator: string;
    load(readAtRoot: (relativePath: string) => Promise<string | null>): Promise<ReadonlyMap<string, string>>;
  };
  /**
   * The exported API of `name` as INSTALLED under one of `dirs` (each a
   * directory the package manager installs into, nearest first), read on
   * demand — never during analysis. With `symbol`, that export's declaration
   * too. Null when the package is not installed there.
   */
  installedApi?(dirs: readonly string[], name: string, symbol?: string): Promise<InstalledPackageApi | null>;
  /**
   * The vulnerable functions an OSV advisory names, where this ecosystem's records state them (`analyze --osv`):
   * `functionsOf` reads one record's `affected[]` for the package `name` — import path → the exported symbols a
   * caller writes; `callHeads` gives the names a call through one import of such a path is written with
   * (`xlib` in `xlib.Unmarshal(…)`), and `unreadable` when the import names the path in a way no call head shows.
   */
  advisoryFunctions?: {
    functionsOf(affected: readonly unknown[], name: string): Array<{ path: string; symbols: string[] }>;
    callHeads(imp: ImportInfo): { heads: string[]; unreadable: boolean };
  };
}

/** What an installed package exports, from its own declarations (`PackageManagerSpec.installedApi`). */
export interface InstalledPackageApi {
  name: string;
  version?: string;
  /** The file the API was read from, absolute. */
  source: string;
  exports: Array<{ name: string; kind: string; signature: string; file: string; line: number }>;
  /** More exports than were read (file or row cap reached). */
  truncated?: boolean;
  /** `symbol`'s declaration with its doc comment, when one was asked for and found. */
  declaration?: { text: string; file: string; line: number };
}

/**
 * Package-recognition rule contributed by a language plugin for the package
 * ecosystem it owns (JS→npm, C#→nuget, Go→go modules, …). The core dependency
 * inventory stays deliberately generic — it parses manifests and cross-checks
 * imports without knowing any specific package — while plugins own the
 * package-specific knowledge: which third-party names map to which functional
 * category, and which imply a framework. Matched by exact (case-insensitive)
 * name; the long-tail name-shape heuristics (`@types/*`, `*-eslint-*`, …) live
 * in core. This is the home for ecosystem-specific package handling, alongside
 * the plugin's other subsections (routes/, data-sources/, …).
 */
export interface KnownPackageRule {
  /**
   * Exact package names this rule covers — an npm bare name (`react`), a Maven
   * `group:artifact` or artifactId, a Go module path (`gorm.io/gorm`), a NuGet
   * id (`Microsoft.EntityFrameworkCore`), a Composer `vendor/pkg`, etc.
   * Case-insensitive. Highest priority (an exact hit always wins over `match`).
   */
  names?: readonly string[];
  /**
   * Regex matched against the LOWERCASED package name, for whole families that
   * share a prefix/shape (`spring-boot-*`, `@aws-sdk/*`,
   * `org.apache.logging.log4j:*`). Lower priority than any exact `names` hit, so
   * specific packages can still override their family. Provide `names`, `match`,
   * or both.
   */
  match?: RegExp;
  /** Functional bucket for the report's Dependencies grouping. */
  category: PackageCategory;
  /** When set, matching packages also imply this framework detection. */
  framework?: { id: string; name: string };
}

/**
 * A regex security rule. Contributed by language plugins (language-specific
 * rules) or by the scanner itself (generic rules that apply to every
 * language).
 */
export interface SecurityRule {
  category: SecurityCategory;
  severity: SecuritySeverity;
  /** Never with `g` or `y`: the scanner asks `test()`, which would then begin where its last match ended, in another file. */
  pattern: RegExp;
  message: string;
  /**
   * Evaluation order across ALL rules (generic + every plugin) — lower runs
   * first. This is observable: issues are reported in rule order, so the
   * order must be stable regardless of plugin registration order.
   */
  priority: number;
  /** Skip this rule in test files. */
  excludeTest?: boolean;
  /**
   * The pattern ends at a value written into a string template (or at the
   * text around it): a match whose end the language's `securityBoundTemplate`
   * places in a template that binds its values is no finding, and the rest of
   * the line is read on. Only for a rule matched line by line.
   */
  interpolates?: boolean;
  /** A text that every match holds: one without it is not searched. */
  holds?: string;
  /**
   * Asked of the code before a match, without the white space between: a match behind a word it finds is none, and the
   * rest of the line is read on. Before the first word of a line stands the line above it. Only for a rule matched line
   * by line, and not a `raw` one.
   */
  notBehind?: RegExp;
  /**
   * Match the whole text rather than line by line, for a statement formatted
   * across lines; reported at the line the match starts on. Keep such a
   * pattern anchored on something distinctive — it is run with the `g` flag.
   */
  multiline?: boolean;
  /**
   * Match the source as written, before the plugin's `securityPreprocess`
   * (which may blank strings and comments), and in comments too — for
   * credentials, which are leaked wherever they are written.
   */
  raw?: boolean;
  /** Only files whose project-relative path matches (Django's `DEBUG = True` means something only in settings). */
  files?: RegExp;
  /** The CWE a finding is an instance of, when the category's default is not it (`CWE-295` for TLS turned off). */
  cwe?: string;
  /**
   * A second look at a match the pattern alone cannot judge: handed the
   * scanned source (after `securityPreprocess`) and the offset the match
   * starts at, it may drop the finding or re-grade it with its own message —
   * an `innerHTML` template whose every interpolated value passes an escaper.
   * `undefined` keeps the finding as the rule states it. Not for `raw` rules.
   */
  judge?: (source: string, at: number) => SecurityJudgement | undefined;
}

/** How a language writes the comment that documents a declaration. */
export interface DocCommentSpec {
  /** Line-comment prefixes whose consecutive lines just above a declaration document it, most specific first (`///`, `//`). */
  line?: readonly string[];
  /** Block comments `[open, close]` ending just above a declaration (`/**` … `*\/`), most specific first. */
  block?: ReadonlyArray<readonly [string, string]>;
  /** The first statement of the body is a string literal that documents it (a Python docstring). */
  docstring?: boolean;
  /** Lines between the comment and the declaration that belong to the declaration: decorators, attributes, annotations. */
  attribute?: RegExp;
  /**
   * What may stand before a `block` opener on its line and still make it documentation: Elixir's `@doc """` /
   * `@moduledoc ~S"""` heredoc (the opener `"""` follows the attribute). A block opening after anything else is code.
   */
  blockLead?: RegExp;
  /** A module's own doc is a statement opening its body (Elixir `@moduledoc """`), not a comment above it. */
  moduleDocInside?: true;
  /** Perl POD: the text between a `=head`/`=pod`/`=item` line and the `=cut` just above the declaration. */
  pod?: true;
  /** The `line` prefixes are matched without regard to case (batch `REM`, `rem`). */
  caseInsensitive?: true;
}

/** What a rule's `judge` decided about one match. */
export interface SecurityJudgement {
  /** Not a finding after all. */
  drop?: boolean;
  /** The severity it carries instead of the rule's. */
  severity?: SecuritySeverity;
  /** The message it carries instead of the rule's — saying why it was re-graded. */
  message?: string;
}

/** Node types / operators that count toward cyclomatic complexity. */
export interface LanguageComplexitySpec {
  /** Node types that open a branch: +1 cyclomatic, +1 plus nesting depth cognitive. */
  branchNodes: ReadonlySet<string>;
  /** Operator texts (`&&`, `or`, …) that count as a branch when they appear in a binary expression. */
  logicalOps: ReadonlySet<string>;
  /**
   * Node types that deepen nesting for the cognitive metric WITHOUT being a
   * branch themselves — nested functions, lambdas, closures. A branch inside a
   * callback is harder to follow than the same branch inline, so it pays the
   * extra depth. Branch nodes always deepen nesting; this set is optional.
   */
  nestingNodes?: ReadonlySet<string>;
  /**
   * Node types that hold a function's parameters (`formal_parameters`, Python's `parameters`, Kotlin's
   * `function_value_parameters`). A `nestingNodes` function written inside one — a default value that is a lambda —
   * is a function of its own: its branches count for no one else, as the control-flow graph never draws a parameter
   * list. Optional; a language with none keeps counting them in the owner.
   */
  parameterListNodes?: ReadonlySet<string>;
  /**
   * Node types that chain their operands with a `logicalOps` token child
   * rather than an `operator` field — the shell's `list` (`build && deploy
   * || rollback`, an unnamed token), F#'s `infix_expression` (a named
   * `infix_op` leaf). Each such token is a branch.
   */
  logicalOpNodes?: ReadonlySet<string>;
}

/**
 * What a node type does to control flow. The shared CFG builder
 * (`core/control-flow.ts`) is a structured-statement interpreter; a role is
 * all it needs from a language to know how to sequence a node, because every
 * language it targets is structured the same way underneath.
 */
/** `LanguagePluginMeta.recordChoice`'s answer for one read: entry key → where the users bind it (file and tag line). */
export type RecordChoice = (
  file: string,
  index: import("./analysis.js").CallArgOrigin["origin"],
  keys: readonly string[],
) => Map<string, Array<{ file: string; line: number }>> | null;

export type ControlFlowRole =
  /** Holds a statement sequence (`statement_block`, `block`). */
  | "block"
  /** Two-way branch on a condition (`if_statement`). */
  | "branch"
  /** Pre-test loop — condition runs before the body (`while`, `for`, `foreach`). */
  | "loop"
  /** Post-test loop — body runs at least once (`do … while`). */
  | "post-test-loop"
  /** Multi-way branch (`switch_statement`). */
  | "switch"
  /** One arm of a switch (`switch_case`, `switch_section`, `switch_default`). */
  | "case"
  /** A label within an arm, as opposed to the arm's statements (`constant_pattern`). */
  | "case-label"
  /** Guarded region (`try_statement`). */
  | "try"
  | "catch"
  | "finally"
  | "return"
  | "throw"
  | "break"
  | "continue"
  /** A labelled statement, for `break`/`continue` with a target. */
  | "label"
  /**
   * A node whose body is entered unconditionally — `else_clause`, `using`,
   * `lock`. The builder descends into it and draws nothing of its own.
   */
  | "wrapper"
  /** Opens a nested function; the CFG stops here rather than inlining it. */
  | "nested-function"
  /** Not control flow at all — comments. Skipped rather than drawn. */
  | "ignore"
  /**
   * A jump whose kind is written in its keyword rather than its node type.
   * Kotlin has one `jump_expression` for `return`, `break`, `continue` and
   * `throw`; `jumpRoles` says which is which.
   */
  | "jump";

/** Which part of a node the builder is asking for. */
export type ControlFlowField =
  | "condition"
  | "consequence"
  | "alternative"
  | "body"
  | "update"
  | "initializer"
  | "value"
  | "label"
  /** The `finally` region, for grammars that mark it with a field. */
  | "finalizer";

/**
 * Per-language control-flow tables, the CFG counterpart of
 * `LanguageComplexitySpec`. Grammars for C-family languages agree on the field
 * names for the parts that matter (`condition` / `consequence` / `alternative`
 * / `body`), so a language usually contributes only `roles`; `fields` exists
 * for the handful that spell a part differently (C# says `update` where
 * TypeScript says `increment`).
 */
export interface LanguageControlFlowSpec {
  /** Tree-sitter node type → the role it plays in control flow. */
  roles: ReadonlyMap<string, ControlFlowRole>;
  /**
   * Field-name candidates per part, tried in order, merged over the defaults
   * in `shared/control-flow-defaults.ts`. A language only lists the parts it
   * spells differently.
   */
  fields?: Partial<Record<ControlFlowField, readonly string[]>>;
  /**
   * Whether a switch arm runs on into the next one when nothing jumps out.
   * True for the C family (`switch`), false for Python's `match` and Kotlin's
   * `when`, where each arm leaves the construct on its own. Defaults to true.
   */
  fallthrough?: boolean;
  /**
   * Arm labels that mean "everything else", matched against the arm's label
   * text. An arm with no label at all is already treated as the default; this
   * is for the grammars that spell the catch-all as a label of its own —
   * Java's `default:`, Python's `case _:`, Kotlin's `else ->`. Without it the
   * switch is drawn with an extra unmatched-value edge past a construct that
   * in fact always matches. Defaults to the list in
   * `shared/control-flow-defaults.ts`.
   */
  wildcardLabels?: readonly string[];
  /**
   * Positional fallback for grammars that name no fields.
   * `{ if_expression: { condition: 0, consequence: 1, alternative: 2 } }` reads
   * "the condition is the first named child, …". A negative index counts from
   * the end, so `-1` is "the last named child". Consulted only when no field
   * name matched, so a grammar that names its parts is unaffected.
   *
   * tree-sitter-kotlin is the reason this exists: it labels nothing, so
   * without positions an `if`'s branches cannot be told apart from its
   * condition and the whole body would go undrawn.
   */
  shapes?: Readonly<Record<string, Partial<Record<ControlFlowField, number>>>>;
  /**
   * For the `jump` role: leading keyword → the role it really plays.
   * `{ return: "return", break: "break", continue: "continue", throw: "throw" }`.
   */
  jumpRoles?: Readonly<Record<string, ControlFlowRole>>;
  /**
   * Node types matching this are skipped rather than drawn, on top of the
   * `ignore` role. For grammars that make keywords named nodes: Pascal has 155
   * of them (`kBegin`, `kEnd`, `kThen`, …) and they sit in statement position,
   * so listing each one would be the whole table.
   */
  ignorePattern?: RegExp;
}

/**
 * Control-flow tables for a language with no parser.
 *
 * The counterpart of `LanguageControlFlowSpec` for the regex tier: where that
 * one maps a grammar's node types to roles, this one recognises constructs in
 * the source text and says how the language delimits a block. The scanner then
 * synthesizes nodes carrying the SAME canonical types (`if_statement`,
 * `while_statement`, …) and hands them to the same interpreter, so a language
 * here needs no second builder — only a vocabulary.
 *
 * Almost every language can start from `BRACE_REGEX_CONTROL_FLOW` in
 * `shared/control-flow-defaults.ts` and override the few lines it spells
 * differently.
 */
export interface LanguageRegexControlFlowSpec {
  /**
   * Statement patterns, tried in order against each trimmed line. The first
   * capture group, when there is one, is the controlling expression and
   * becomes the node's label. `type` must be a canonical type the shared role
   * table names. `negated` marks a construct whose body runs when the capture is
   * false (`unless x`, `until x`); its condition is drawn as `!x`, so the graph's
   * true/false edges read right.
   */
  statements: readonly { match: RegExp; type: string; negated?: boolean }[];
  /** Token(s) that open a nesting level. Default `{`. */
  blockOpen?: RegExp;
  /** Token(s) that close one. Default `}`. */
  blockClose?: RegExp;
  /** Line-comment introducers, blanked before anything is matched. Default `//`. */
  lineComments?: readonly string[];
  /** Block-comment delimiters. Default `/* … *\/`. */
  blockComment?: readonly [string, string];
  /** String delimiters, blanked so a brace inside one cannot move the nesting. */
  quotes?: readonly string[];
  /** A character stands between apostrophes (`'"'`, `'{'`) and no string does; a lone apostrophe is something else (a Rust lifetime). */
  characterLiterals?: boolean;
  /** Whether a string may span lines (Python, Ruby heredocs, Go backticks). */
  multilineStrings?: boolean;
  /** `else if` / `elsif` / `elif`, capturing the condition. */
  elseIf?: RegExp;
  /** A bare `else`. */
  else?: RegExp;
  /** `catch` / `rescue` / `except`. */
  catch?: RegExp;
  /** `finally` / `ensure`. */
  finally?: RegExp;
  /**
   * A switch arm label, capturing the matched value (absent capture = default). A second capture is what the arm says
   * on the label's own line; it may open a block (`Some(kit) => if kit.clean {`).
   */
  case?: RegExp;
  /** Whether the label of an arm may run over several lines (`Some(kit)⏎ if kit.clean && home =>`). */
  labelsOverLines?: boolean;
  /** Whether an arm runs on into the next one, as in C (default). */
  fallthrough?: boolean;
  /**
   * Blank regular-expression literals as well as strings. Only for languages
   * that have them as a literal form (JavaScript, TypeScript): `/\}\{/` holds
   * braces that would otherwise move the nesting, and this repo's own source
   * has enough of them to be the largest remaining source of error.
   */
  regexLiterals?: boolean;
  /**
   * Lines that open a nested function or closure. The scan draws the whole
   * block as one step rather than descending, matching where the tree-sitter
   * tier stops. Defaults to a broad C-family pattern.
   */
  nestedFunction?: RegExp;
  /**
   * Keyword-delimited blocks (`if … end`, `do … end`, `End If`, `Next`): what one
   * blanked, trimmed line opens. When set it replaces brace counting; what a line
   * closes is still `blockClose` (every match, and the run the line starts with).
   * `open` names each block the line opens, innermost last; `middle` marks a line
   * that continues the enclosing block at the block's own level (`else`, `elsif`,
   * `rescue`, `Catch`). The scan keeps a stack of these names, which is how a
   * modifier `if` (`return x if y`) is told from one that opens a block: only the
   * hook knows, and it says.
   */
  blockDelta?: BlockDelta;
  /** Block names whose `middle` lines are arms of the block, not a step out of it (`else` in a Ruby `case`). */
  armBlocks?: ReadonlySet<string>;
  /**
   * A guarded statement on one line that is not `if (cond) stmt`: Ruby's `stmt if
   * cond`, VB's `If c Then s`. Returns the condition and the guarded statement, and
   * `negated` when the statement runs on a false condition (`stmt unless cond`).
   */
  inlineGuard?: InlineGuard;
  /**
   * A function's text as the language's compiler sees it, lines kept (blanked, never removed): a C-family
   * conditional-compilation arm no compiler takes (`#if 0`) is left out, and where the arms together are no
   * valid body, only the first of each. The scan reads this text instead of the raw one.
   */
  sourceView?(text: string): string;
  /**
   * The words of a language whose constructs are expressions and stand anywhere in a line (`let goals = if home { 2 }
   * else { 1 }`), each with what it does. Its complexity is read from these words and the brackets
   * (core/expression-complexity.ts); the graph still comes from the statements of the lines.
   */
  expressions?: ReadonlyMap<string, ExpressionRole>;
}

/**
 * What a word does in a language whose constructs are expressions. No value ends with one of these words.
 * `branch`, `loop`, `each` (a loop whose head begins with a pattern) and `choice` (a block of arms, `pattern => value`) decide
 * something, and `else` goes on with a branch. `function` begins one, `type` a block of members. `pattern` puts one into a
 * head up to its `=`, `value` ends the one of an `each`. The brace behind a `block` word opens no construct's block. A `plain` word does nothing else.
 */
export type ExpressionRole = "branch" | "else" | "loop" | "each" | "choice" | "function" | "type" | "pattern" | "value" | "block" | "plain";

/** See `LanguageRegexControlFlowSpec.blockDelta`. */
export type BlockDelta = (code: string) => { open: readonly string[]; middle?: boolean };
/** See `LanguageRegexControlFlowSpec.inlineGuard`. */
export type InlineGuard = (code: string) => { head: string; tail: string; negated?: boolean } | null;

/**
 * Optional AST/source-level extractor hooks for tree-sitter languages.
 * A language without a hook simply contributes nothing for that field —
 * exactly like the old shared extractors that returned [] for languages
 * they didn't understand.
 */
export interface AstExtractorHooks {
  /**
   * Request input followed to a dangerous call inside each request handler
   * (shared/handler-taint.ts). Merged with the regex findings; a finding of
   * the same category on the same line replaces the regex one.
   */
  taint?(tree: Tree, sourceText: string, filePath: string, facts?: import("./analysis.js").TaintFacts): import("./analysis.js").SecurityIssue[];
  /** Type-position references from the raw AST (params, casts, new-expressions). */
  typeReferences?(tree: Tree, filePath: string): TypeReference[];
  /** Interactive UI elements (buttons, inputs with handlers) from the AST. */
  interactiveElements?(tree: Tree, sourceText: string): InteractiveElementInfo[];
  /**
   * The calls a file's markup makes outside any script function — a Vue/Svelte
   * template's `@click="markAllRead"`, `@save="store.actions.updateOne($event)"`.
   * Core classifies them like the file's own calls and adds them to `<setup>`,
   * the component's scope the template closes over. Null/empty when the file's
   * handlers already sit inside functions (JSX). `declared`: the names of the
   * file's own functions and methods — a handler naming one is that function.
   */
  markupCalls?(elements: readonly InteractiveElementInfo[], filePath: string, declared?: ReadonlySet<string>): import("./analysis.js").CallInfo[];
  /**
   * Functions the markup itself defines: an inline function handed to a child
   * component as a prop (Vue `:add="(club) => create.mutateAsync(club)"`) runs
   * when the child calls the prop, so it is a function of its own — named
   * `<Tag:prop@line>` — whose calls core classifies like the script's.
   */
  markupFunctions?(elements: readonly InteractiveElementInfo[], filePath: string, declared?: ReadonlySet<string>): import("./analysis.js").FunctionInfo[];
  /**
   * Values the file's markup binds to child components' props whose origin the
   * file shows (`<ClubCard clubId={id} />`, `<ClubCard :club-id="clubId" />`):
   * `FileAnalysis.propBindings`. `rawSource` is the file before preprocessing
   * (a Vue SFC's template is blanked out of `sourceText`).
   */
  propBindings?(tree: Tree, sourceText: string, rawSource: string, filePath: string): import("./analysis.js").PropBinding[];
  /**
   * The prop bindings of the same file `propBindings` just read whose value it could not read
   * (`FileAnalysis.unreadPropBindings`); called right after it, with the same tree.
   */
  unreadPropBindings?(tree: Tree): NonNullable<import("./analysis.js").FileAnalysis["unreadPropBindings"]>;
  /** The element parameters of callbacks a collection is iterated with (`FileAnalysis.propElements`). */
  propElements?(tree: Tree, sourceText: string): NonNullable<import("./analysis.js").FileAnalysis["propElements"]>;
  /**
   * The file's own functions its markup hands a child by name as a prop, where no event binding says so
   * (`<KitRow order={orderKit} />`): `FileAnalysis.functionProps`. `declared` names the file's functions and methods.
   */
  functionProps?(tree: Tree, sourceText: string, declared: ReadonlySet<string>, imports?: readonly import("./analysis.js").ImportInfo[]): import("./analysis.js").FunctionPropBinding[];
  /**
   * Reactive cells the file writes and the callbacks a change re-runs (`FileAnalysis.reactiveCells`),
   * given the functions extracted so far so a write is named by the function it sits in.
   */
  reactiveCells?(tree: Tree, sourceText: string, functions: ReadonlyArray<{ name: string; line: number; endLine: number }>): import("./analysis.js").ReactiveCells | null;
  /** Store state the file's watchers read and the store actions writing state: `FileAnalysis.storeWatch`. */
  storeWatch?(tree: Tree, sourceText: string, functions: ReadonlyArray<{ name: string; line: number; endLine: number }>): import("./analysis.js").StoreWatch | null;
  /** Outputs of components the code opens and subscribes to: `FileAnalysis.componentSubscriptions`. */
  componentSubscriptions?(tree: Tree, sourceText: string): import("./analysis.js").ComponentSubscription[];
  /** Values provided to descendant components by key, and injected from ancestors: `FileAnalysis.contextValues`. */
  contextValues?(tree: Tree, sourceText: string): import("./analysis.js").ContextValue[];
  /** Props a component's watchers re-run on and the locals a parent binds them to: `FileAnalysis.propFlows`. */
  propFlows?(tree: Tree, sourceText: string, rawSource: string, filePath: string, functions: ReadonlyArray<{ name: string; line: number; endLine: number }>): import("./analysis.js").PropFlows | null;
  /** Calls on an app-wide event bus, and calls of functions that may wrap a listener: `FileAnalysis.busEvents`. */
  busEvents?(tree: Tree, sourceText: string): import("./analysis.js").BusEventSite[];
  /** Calls of an on-chain contract's function by name (wagmi/viem options, an ethers instance): `FileAnalysis.contractCalls`. */
  contractCalls?(tree: Tree, sourceText: string): import("./analysis.js").ContractCallSite[];
  /** Subjects a service holds, their `.next` calls and the subscriptions on them: `FileAnalysis.subjectFlows`. */
  subjectFlows?(tree: Tree, sourceText: string, functions: ReadonlyArray<{ name: string; line: number; endLine: number }>): import("./analysis.js").SubjectFlows | null;
  /**
   * UI screens for tree-sitter languages with designer/markup code embedded in
   * source files (e.g. WinForms `*.Designer.cs`). Regex-path languages use
   * `RegexLangSpec.extractScreens` instead.
   */
  screens?(tree: Tree, sourceText: string, filePath: string): import("./analysis.js").ScreenInfo[];
  /** Rendered sub-components (e.g. JSX <UserTable />). */
  subComponents?(tree: Tree, sourceText: string, imports: ImportInfo[]): SubComponentInfo[];
  /**
   * Nested component tree mirroring the UI's element nesting (React JSX AST,
   * Angular inline templates). Stored on `FileAnalysis.templateTree` and
   * consumed by the screen builder. Vue/Svelte populate this from their SFC
   * preprocess instead.
   */
  componentTree?(tree: Tree, sourceText: string, imports: ImportInfo[]): import("./analysis.js").TemplateComponentNode[];
  /** Component events (e.g. Vue defineEmits / emit calls). */
  events?(sourceText: string): EventInfo[];
  /**
   * For a component that references an EXTERNAL template file rather than an
   * inline one (Angular `templateUrl: './x.html'`) — the raw url string, so a
   * project-level pass can read the sibling file and back-fill the component's
   * template-derived data. Null when the file has an inline template or none.
   */
  externalTemplate?(sourceText: string): string | null;
  /**
   * Custom-element (Web Component) registrations in the file
   * (`customElements.define("x-y", Cls)`, Lit `@customElement("x-y")`), so the
   * component graph can join `<x-y>` markup usages to the defining file.
   */
  customElements?(sourceText: string): CustomElementDef[];
  /** Members installed on every component instance → `FileAnalysis.globalMembers`. */
  globalMembers?(sourceText: string): GlobalMemberDef[];
  /** HTTP client instances created with a base URL → `FileAnalysis.httpClientBases`. */
  httpClientBases?(tree: Tree, sourceText: string): Record<string, string>;
  /** The HTTP servers the file starts, with their listen ports → `FileAnalysis.serverListens`. Present exactly where `statesServerListens` is set. */
  serverListens?(tree: Tree, sourceText: string): import("./analysis.js").ServerListen[];
  /** State-store module registrations → `FileAnalysis.storeModules`. */
  storeModules?(tree: Tree, sourceText: string): Array<{ name: string; ref: string; line: number }>;
  /** What store-building code returns, as written → `FileAnalysis.storeShapes`. */
  storeShapes?(tree: Tree, sourceText: string, filePath: string): StoreShapes | undefined;
  /** HTTP clients configured with a base, host included → `FileAnalysis.httpClientRegistrations`. */
  httpClientRegistrations?(tree: Tree, sourceText: string): HttpClientRegistration[];
  /** Infrastructure the code declares (AWS CDK constructs) → `FileAnalysis.deployedResources`. */
  deployedResources?(tree: Tree, sourceText: string): import("./analysis.js").DeployedResourceFact[];
  /** Entry points that are not routes — MCP tools, editor commands, CLI commands → `FileAnalysis.entryPoints`. */
  entryPoints?(tree: Tree, sourceText: string): EntryPointInfo[];
  /** Forwarding rules a code file declares (`vite.config.ts` `server.proxy`) → `FileAnalysis.proxyRules`. */
  proxyRules?(tree: Tree, sourceText: string, filePath: string): ProxyRule[];
  /** API-client generators a config file sets up (`kubb.config.ts`) → `FileAnalysis.generatedClients`. */
  generatedClients?(tree: Tree, sourceText: string, filePath: string): GeneratedClientConfig[];
  /** Modules a test file replaces with a test double (`vi.mock("./api")`) → `FileAnalysis.mockedModules`. */
  mockedModules?(tree: Tree, sourceText: string): string[];
  /** Files opened by a path spelled out in literals (`new File("config/league.yml")`) → `FileAnalysis.filePathReads`. */
  filePathReads?(tree: Tree, sourceText: string): import("./analysis.js").FilePathRead[];
  /** Calls handing a path literal to a project function → `FileAnalysis.pathArgCalls`. */
  pathArgCalls?(tree: Tree, sourceText: string): PathArgCall[];
  /** Listeners bound to page elements by selector → `FileAnalysis.domBindings`. */
  domBindings?(tree: Tree, sourceText: string): import("./analysis.js").DomBinding[];
  /** Template scopes registered by name and templates bound to controllers → `FileAnalysis.scopeRegistrations`. */
  scopeRegistrations?(tree: Tree, sourceText: string): import("./analysis.js").ScopeRegistration[];
  /** Project classes constructed with a string argument → `FileAnalysis.instantiations`. */
  instantiations?(tree: Tree, sourceText: string): Instantiation[];
  /** URL-shaped module-level values by name (`environment.apiUrl`) → `FileAnalysis.moduleValues`. */
  moduleValues?(tree: Tree, sourceText: string): Record<string, string>;
  /** Plain string constants a module defines at its top level, by name (`LOAD_CLUBS`, `ACTIONS.FETCH_CLUBS`) → `FileAnalysis.stringConstants`. */
  stringConstants?(tree: Tree, sourceText: string): Record<string, string>;
  /** The file's module-level value-flow facts → `FileAnalysis.moduleValueFlow` (see `ValueFlowFact`). */
  moduleValueFlow?(tree: Tree, sourceText: string): ValueFlowFact[];
  /** The names the file declares as function types (C# `delegate`) → `FileAnalysis.functionTypeAliases`. */
  functionTypeAliases?(tree: Tree, sourceText: string): string[];
  /** URL-holding markup attributes the file's scripts read → `FileAnalysis.attributeReads`. */
  attributeReads?(tree: Tree, sourceText: string): Array<{ attribute: string; method?: string; line: number }>;
  /** Pages a browser driver opens by address (`page.goto`, `cy.visit`) → `FileAnalysis.browserNavigations`. */
  browserNavigations?(tree: Tree, sourceText: string): import("./analysis.js").BrowserNavigation[];
  /**
   * The routes and route facts the file's place states — file-based routing (a `pages/` or `app/` folder) —
   * read with its own sub-project's frameworks and its path below that root. Asked for every file but tests,
   * after the extractors; `routes` are appended to `FileAnalysis.routes`, `facts` to `routeFacts`.
   */
  fileRoutes?(input: FileRouteInput): { routes: import("./analysis.js").RouteInfo[]; facts: import("./analysis.js").RouteFact[] };
  /** The call mounting a browser app's root component, when the file makes one → `FileAnalysis.appMount`. */
  appMount?(tree: Tree, sourceText: string, filePath?: string, frameworkIds?: readonly string[]): { line: number; routed?: true } | undefined;
  /**
   * Paths the file names as string data that the toolchain loads as modules
   * (glob imports, worker URLs, config-file script paths) →
   * `FileAnalysis.pathReferences`, which reachability follows.
   */
  pathReferences?(sourceText: string): string[];
  /**
   * Variable → import-source aliases, any scope
   * (`const store = useUserStore()` → store resolves to useUserStore's source).
   * A rich binding also names the FACTORY the variable came from, so a member
   * call whose leaf doesn't exist in the source module (`mutation.mutateAsync`)
   * can fall back to the factory symbol (see CallInfo.via).
   */
  variableAliases?(tree: Tree, imports: ImportInfo[]): Map<string, string | VariableAliasBinding>;
  /**
   * Dependency-injection container registrations in the file
   * (`services.AddScoped<IRepo, Repo>()`, `{ provide: X, useClass: Y }`, a
   * Spring stereotype class) → `FileAnalysis.diBindings`. The symbol linker
   * joins them to injection points project-wide; the hook only reports what
   * this file registers.
   */
  diBindings?(tree: Tree, sourceText: string, filePath: string): import("./analysis.js").DiBinding[];
  /** Type aliases the file declares → `FileAnalysis.typeAliases` (the aliased type as written; core follows them). */
  typeAliases?(tree: Tree, sourceText: string): import("./analysis.js").TypeAliasInfo[];
  /** Module-level names bound to another name (`s = attrs`) → `FileAnalysis.nameAliases` (as written; core follows them). */
  nameAliases?(tree: Tree, sourceText: string): import("./analysis.js").NameAliasInfo[];
  /**
   * States which functions and methods a test runner runs (`FunctionInfo.testCase`), in place, for a file the path rules
   * call a test file (`isTestFile`): the plugin knows its framework's naming, core knows the path.
   */
  testCases?(functions: import("./analysis.js").FunctionInfo[], classes: import("./analysis.js").ClassInfo[], isTestFile: boolean): void;
  /** The names the module binds at its top level, with the lines each owns → `FileAnalysis.moduleNames` (what an edit there changes). */
  moduleNames?(tree: Tree, sourceText: string): import("./analysis.js").ModuleNameSpan[];
  /** The names the module-level blocks of a package's index file bind → `FileAnalysis.blockNames`. */
  blockNames?(tree: Tree, sourceText: string, filePath: string): string[];
  /** Typed variables declared at module level (`var dmLeague: TdmLeague;`) → `FileAnalysis.moduleBindings` (types as written). */
  moduleBindings?(tree: Tree, sourceText: string): import("./analysis.js").ModuleBindingInfo[];
  /** The namespace the file's free functions live in → `FileAnalysis.declaredNamespace` (PHP `namespace X;`). */
  declaredNamespace?(tree: Tree, sourceText: string): string | null;
  /**
   * The class another file of the language family names this file's top-level functions through → `FileAnalysis.facadeClass`
   * (Kotlin: `ClubsKt` for `Clubs.kt`, or the `@file:JvmName` it states). Read only for a file that has such functions.
   */
  facadeClass?(sourceText: string, filePath: string): string | null;
  /** The heads of the package paths the file calls through, with no binding of the name in the file → `FileAnalysis.packageHeads`. Read once the file's calls and package are known. */
  packageHeads?(tree: Tree, analysis: import("./analysis.js").FileAnalysis): string[];
  /**
   * Members the file's top-level declarations give its facade class that no function states — Kotlin's `val x` /
   * `var x` read through `ClubsKt.getX()` / `setX(…)`. Appended to `FileAnalysis.functions` (marked `synthetic`, so
   * no complexity row) before the facade is named; empty for a file that has no facade (a script).
   */
  facadeFunctions?(tree: Tree, sourceText: string, filePath: string): import("./analysis.js").FunctionInfo[];
  /** The package or namespace the file's declarations belong to → `FileAnalysis.packageName` (C# `namespace League.Clubs;`). */
  packageName?(tree: Tree, sourceText: string): string | null;
  /**
   * Where the file declares types in more than one package (C# namespace blocks side by side or nested), each block's
   * package and lines → `FileAnalysis.packageBlocks`; empty for a file of one package.
   */
  packageBlocks?(tree: Tree, sourceText: string): import("./analysis.js").PackageBlock[];
  /** The names of the classes the file declares inside a function body or lambda → `FileAnalysis.localTypes` (Kotlin `data class Config(..)` in a test body). */
  localTypes?(tree: Tree): string[];
  /**
   * Typed locals of the file's TOP-LEVEL statements (C# `Program.cs`,
   * a script body) → the `<setup>` pseudo-function's `localTypes`, so
   * `var pricing = app.Services.GetRequiredService<IPricing>(); pricing.Quote()`
   * resolves like it would inside a method.
   */
  topLevelLocalTypes?(tree: Tree, sourceText: string): import("./analysis.js").FunctionInfo["localTypes"];
}

/** Rich variable-alias value: the module the binding resolves to + the factory that made it. */
export interface VariableAliasBinding {
  /** Import source of the factory (`../composables/useShopCart`). */
  source: string;
  /** The factory function's name (`useShopCart`). */
  factory?: string;
  /** The member of the factory's result a renamed binding was destructured from (`{ refresh: reload }` → `refresh`). */
  member?: string;
}

/** Location of a tree-sitter grammar WASM inside an npm package. */
export interface GrammarVariant {
  pkg: string;
  wasm: string;
}

/**
 * Tree-sitter grammar declaration for a language. Registered into
 * `parsers/parser-manager.ts` by the registry (push pattern — parser-manager
 * is imported from plugin base classes, so it can't import the registry).
 */
export interface GrammarSpec {
  /** Grammar variants: key → wasm location. Most languages have exactly one, keyed by the language id. */
  variants: Readonly<Record<string, GrammarVariant>>;
  /** Pick the variant key for a file (e.g. .tsx → "tsx"). Defaults to the language id. */
  keyForFile?(filePath: string): string;
}

/** Where the file being preprocessed lives, for a plugin whose reading depends on its project's files. */
export interface PreprocessContext {
  absolutePath: string;
  projectRoot: string;
}

/** Result of a container-format preprocess (e.g. Vue SFC → its <script> block). */
export interface PreprocessOutcome {
  /** The source text to parse (e.g. the <script> block). */
  sourceText: string;
  /** The effective language of that source. */
  language: Language;
  /** Run after extraction to merge container data back in (e.g. Vue template elements). */
  postExtract?(analysis: FileAnalysis, rawSource: string): void;
  /**
   * `postExtract` adds classes or typed locals the call scan could not see (a Lua table's functions): the
   * member calls the scan held back as noise (`Club.new(…)`) are put back for the receivers it now types.
   */
  restoreTypedCalls?: true;
  /**
   * The source is one block of a larger file (a Vue / Svelte `<script>`): the
   * rest — a template — may use what the block imports, so no import of it is
   * judged unused.
   */
  embedded?: true;
  /**
   * The file is a JSON/markup wrapper and `sourceText` is all its code (a notebook's code cells): the
   * file's line count and its minified flag are judged on `sourceText`, never on the wrapper's bytes.
   */
  codeOnly?: true;
}

/** What a type alias holds (`CallExtractionHooks.aliasedValue`), and whether what is held, or what a pointer reaches, is only read. */
export interface AliasedValue {
  held: "value" | "reference" | "pointer";
  readonly: boolean;
}

/** What a binding states of the name it binds (`CallExtractionHooks.nearerReceiver`): a type as written, or its source as `CallInfo.receiverFrom` spells it. */
export type NearerReceiver = Partial<NonNullable<CallInfo["receiverFrom"]>>;

/**
 * Call-extraction hooks: everything language-specific about finding and
 * classifying calls. Registered into `shared/call-graph.ts` by the registry
 * (push pattern — call-graph is imported from plugin code, so it can't
 * import the registry itself).
 */
export interface CallExtractionHooks {
  /** AST node types that represent function/method calls in this language. */
  callNodeTypes: ReadonlySet<string>;
  /**
   * Node types that open a nested function/class scope. NOTE: unioned across
   * all plugins — `extractCalls` stops at any registered scope type
   * regardless of language (grammar node names rarely collide, so this
   * matches per-language behavior in practice).
   */
  nestedScopeTypes?: readonly string[];
  /**
   * The subset of nested-scope types that are function EXPRESSIONS (arrow
   * functions, lambdas). When such a node is anonymous — not bound to a name
   * via a variable declarator — `extractCalls` descends into it and attributes
   * its calls to the enclosing function: an inline `onClick={() =>
   * addToCart(id)}` or a `useEffect(() => { fetch(...) })` callback executes
   * on behalf of the function that wires it. Named bindings still stop the
   * walk (they are extracted as their own functions). Unioned across plugins.
   * A class BODY may be listed too (Java's `new Task<T>() { public T get() {
   * … } }`, met inside a method body): the methods it declares belong to no
   * named symbol, so a nested scope whose parent is an anonymous scope is read
   * on as well.
   */
  anonymousScopeTypes?: readonly string[];
  /**
   * Parent node types that bind an `anonymousScopeTypes` node to a name — it is
   * then a function of its own and stays a boundary, as JS's `const f = () => {…}`
   * (`variable_declarator`, always) does: Python `on_ready = lambda: start()`.
   */
  namedBindingTypes?: readonly string[];
  /**
   * Function-value node types a binding site's value may be that the plugin does NOT extract as a function (Python
   * `lambda` inside a function: `kickoff = lambda: 2`). Such a binding is a value the function holds, so a bare call of
   * its name is a call of that value (`CallInfo.boundLocally`), never of a module function of the same name.
   */
  unextractedFunctionValues?: readonly string[];
  /**
   * The names a body binds that `bindingSites` cannot state because the grammar names them by child type, not by field
   * (Kotlin `val kickoff = …`, a local `fun kickoff()`, a lambda or loop variable). A bare call of one is a call of that
   * value or local function (`CallInfo.boundLocally`), never of a module function of the same name.
   */
  bodyBoundNames?(body: Node): Iterable<string>;
  /**
   * The names of the functions a scope's own body declares (JavaScript `function lap() {}`). A name an enclosing
   * scope declares as a function is that function at a call inside it, so a local an outer scope binds under the
   * same name (`var lap = window`) is not what the call names (`CallInfo.boundLocally` stays unset). So are the
   * names the scope binds to a module it loads (`const { lap } = require("./lap")`): an import of that scope.
   */
  declaredFunctionNames?(scope: Node): Iterable<string>;
  /**
   * Declaration node types whose declarators are locals (Java `local_variable_declaration`). A function
   * expression bound there is a value the plugin does not extract as a function, so it is anonymous: its
   * calls are the enclosing function's (`Runnable r = () -> club.save();`). Unset, a declarator names it.
   */
  localDeclarationTypes?: readonly string[];
  /**
   * A function expression the plugin extracts as a function of its own though no declarator names it — a
   * callback handed on to run later (`toast.action = () => …`, a dialog output's `subscribe(() => …)`): its
   * name, else null. The walk stops there, as at a named function, and records the function it sits in
   * handing it on (`passed: "argument"`), so what reached the writer's calls still reaches them.
   */
  heldFunction?(node: Node): string | null;
  /**
   * A node that DEFINES a named function, for a grammar whose function and
   * value bindings share one node type (F# `let f x = …` vs `let x = …`, both
   * `function_or_value_defn`): the module-level walk that builds `<setup>`
   * stops at it, while a function body's walk still reads the body's local
   * value bindings (which a `nestedScopeTypes` entry would cut off).
   */
  isFunctionDefinition?(node: Node): boolean;
  /**
   * A nested function the module-level walk that builds `<setup>` reads into:
   * an anonymous callback that runs on the module's behalf (`computed(() => …)`,
   * `useQuery({ queryFn: async () => … })`), unlike a function bound to a name
   * or a handler registered on a router. Absent: the walk stops at every one.
   */
  runsAtTopLevel?(node: Node): boolean;
  /**
   * Module-level code is a script run top to bottom (Python, PHP): a name called again on another line is a
   * `<setup>` row of its own, so every line that calls it is listed. Two calls on one line stay one row, and so does
   * a call keyed by its argument (`keyOf`, one row per name and key) or a value handed on. Absent: one row per name,
   * as in a function body.
   */
  topLevelRowPerLine?: boolean;
  /** Call node types whose arguments are scanned for callback identifiers (also unioned). */
  callbackArgNodeTypes?: readonly string[];
  /**
   * Arguments of a call node (one of `callNodeTypes`) that hand a function on beyond a bare
   * identifier: a member (`register(this.onSave)`, `Thread(target=self.run)`), a method
   * reference (`this::save`, `::save`), a method group (`Register(Save)`). `name` is spelled the
   * way a call of it would be (`this.save`, `Club.save`). `ownMember` marks a member of the
   * instance itself (`self.run`), which a bound receiver parameter does not turn into a value; `nameOnly`, a name the call
   * only spells (`CallInfo.nameOnly`).
   */
  passedArguments?(call: Node): Array<{ name: string; node: Node; ownMember?: boolean; nameOnly?: boolean }>;
  /**
   * Names the node reads without parentheses where the language runs a routine named so (Pascal: `N := ACar.Shine`,
   * `if qry.IsEmpty then`, `N + Points`), spelled the way a call of it would be. Asked of every node the call walk
   * visits; each is recorded as a call with `read: true` (`CallInfo.read`), unless the body also calls the name.
   * `passed`: the operand takes the routine's address (`@CompareClubs`) — handed on, never run there.
   */
  readNames?(node: Node): Array<{ name: string; node: Node; passed?: true }>;
  /**
   * The subjects of the `with` statements a call node sits in the body of (Pascal `with Club do Save;`, a Kotlin scope
   * lambda `with(club) { save() }`), innermost first, when the call is a bare name one of them may own as a member; recorded as `CallInfo.withSubjects`.
   */
  withSubjectsOf?(node: Node): string[] | null;
  /**
   * Where this grammar binds a name locally, so the callback-argument scan can
   * tell a function passed by reference (`items.map(formatUser)`) from a
   * value passed by name (`save(user)`, `repo.find(user_id)`): an identifier
   * the function binds itself — a parameter, a declarator, an assignment
   * target, a loop or catch variable — names a value, never a definition the
   * linker could reach, and is not recorded as a call. Without this every
   * such argument became a "call" that the linker then resolved by name or
   * through a factory alias to an unrelated function.
   *
   * Node type → the fields holding the bound pattern: the parameter list of
   * a function-like node (`arrow_function` → `parameter`, `parameters`),
   * `variable_declarator` → `name`, Python `assignment` → `left`; `"*"` for
   * every name the node lists (Python `nonlocal a, b`). Unioned across
   * plugins. A bare call of a name so bound is a call of that value
   * (`CallInfo.boundLocally`), never of an import of the same name.
   */
  bindingSites?: Readonly<Record<string, readonly string[]>>;
  /**
   * The call node types whose bare name is always a method, in a language that keeps variables and methods apart (Java
   * `load(squad)` beside a local `load`): no local, parameter or loop variable of that name hides the method, so such a
   * call is never `CallInfo.boundLocally`.
   */
  methodOnlyCallTypes?: readonly string[];
  /**
   * How to read the names out of a bound pattern: pattern node type → the
   * fields that hold further bound names, or `"*"` for every named child
   * (`object_pattern` → `*`, `pair_pattern` → `value`, `default_parameter` →
   * `name`). Identifiers and shorthand pattern identifiers are the leaves;
   * any other node in a bound position — `obj.x = …`, a type annotation, a
   * default value — binds nothing. Unioned across plugins.
   */
  bindingPatterns?: Readonly<Record<string, readonly string[]>>;
  /**
   * Full call-name resolution for this language. Implementations typically
   * delegate to `genericResolveCallName` from shared/call-graph.ts with
   * language-specific options.
   */
  resolveCallName?(node: Node): string | null;
  /**
   * A call whose callee is a member of a module loaded in place
   * (`require("./x").registerKits()`, `(await import("./x")).promote()`): the
   * member name. `resolveCallName` leaves these null so a function body's
   * extra-call pass can attach the module path; the module-level walk still
   * records the name (`extractTopLevelCalls`).
   */
  loadedCallName?(node: Node): string | null;
  /**
   * Extra call collection beyond plain call expressions (JSX component
   * references, Python decorators). `resolve` is this language's resolver.
   * `passed` marks a name handed on rather than invoked (a JSX attribute value, a returned function,
   * a value of a dispatch map). Of these, only `property` names are read at a module's top level too.
   * `extra.libraryOption` marks a `property` value a library runs from the holder's method (`CallInfo.libraryOption`).
   */
  collectExtraCalls?(
    node: Node,
    addResult: (name: string, node: Node, passed?: "attribute" | "return" | "property", returnedAs?: string, extra?: { libraryOption?: string }) => void,
    resolve: (node: Node) => string | null,
  ): void;
  /**
   * Every node type `collectExtraCalls`, `destructuredFromCall` and `heldFunction` act on. Stated, the call walk
   * skips a childless child of any other type, as it does for a plugin with none of those hooks; unstated, a
   * plugin with one of them is shown every node.
   */
  perNodeTypes?: readonly string[];
  /**
   * Whether a call is one its own file states is a member of a project value, whatever its leaf name says:
   * `ACTIONS.send(club)` on `const ACTIONS = { send: sendClub }` is the map's `send`, never a response's. Such a
   * call is kept though its leaf is in the noise list.
   */
  statedMember?(node: Node, name: string): boolean;
  /**
   * Whether a noise-named member call reads a key off a name the file imports from the project
   * (`ACTIONS.map(club)`): kept as a call marked `CallInfo.mapMember`, which the linker joins only through
   * the exporting file's own dispatch map.
   */
  importedMapMember?(node: Node, name: string): boolean;
  /**
   * Whether a call site's own block binds the name it calls (or the head of the receiver it calls through): per
   * site, so a `{ const save = … }` in one block does not hide a module function `save()` called from a sibling,
   * and a block's `let v = make()` hides the parameter `v` only inside it. Without it the function's every binding
   * counts for every site. For a dotted name the answer is about its head, and true only where a nested block's
   * untyped declaration shadows a parameter (a typed one is `receiverTypeOf`'s). Sets `CallInfo.boundLocally`.
   */
  boundAt?(node: Node, name: string): boolean;
  /**
   * Whether the name a bare call (or a name handed on) uses is a parameter of a callback written in place around the site
   * (an anonymous function no `FunctionInfo` of its own lists, in a function body or at the module's top level). Sets
   * `CallInfo.boundLocally` and `CallInfo.callbackParam`; part of the call's dedup key.
   */
  callbackBoundAt?(node: Node, name: string): boolean;
  /**
   * The block whose own function value a bare call of `name` reaches at this site (its `FunctionInfo.blockScope`),
   * as a key, or null where none is in scope. Part of the call's dedup key, so `if (a) { const k = () => 1; k() }
   * else { k() }` stays two calls: the linker answers the first from the block's function and the second from the
   * module's.
   */
  blockFunctionAt?(node: Node, name: string): string | null;
  /**
   * Where the declaration a bare called name is bound to at this site stands, or null: stated only where the file declares or
   * imports a function of that name elsewhere too, so that the scopes of the syntax tree say which one is meant. Sets
   * `CallInfo.declaredAt`; part of the call's dedup key, so calls of two namesakes in one function stay two. `"outside"` where
   * no function of the file is meant (`CallInfo.boundOutside`).
   */
  declaredAt?(node: Node, name: string): DeclarationSpan | "outside" | null;
  /**
   * Whether the head of a dotted call (`cache` of `cache.get(x)`) is a binding of a scope below the module — a
   * parameter, a local, a loop or catch variable — at this site. Sets `CallInfo.receiverRebound`: the call is on that
   * value, so no member of a same-file namesake object answers it by its full name.
   */
  receiverReboundAt?(node: Node, name: string): boolean;
  /**
   * What the head of a dotted call (`club` of `club.rename()`) is at this site where a binding nearer than another one of that
   * name in the function holds it: a lambda's parameter, a loop or `catch` variable, a block's local, an assignment over the
   * function's own parameter. The type or the source that binding states, `{}` where it states neither, null where no nearer
   * binding is meant. Sets `CallInfo.receiverType` or `receiverFrom`, and `receiverUntyped`: the outer binding's type is never
   * the receiver's. Part of the call's dedup key.
   */
  nearerReceiver?(node: Node, name: string): NearerReceiver | null;
  /**
   * What the declaration the head of a dotted call reads at this site says of a library's type (`DeclaredReceiver`), or null:
   * where that declaration is not certain (an unread binding, an inherited member, a pattern whose reach is not read), nothing.
   * Sets `CallInfo.receiverDeclared`; part of the call's dedup key.
   */
  declaredReceiverAt?(node: Node, name: string): DeclaredReceiver | null;
  /**
   * The export a call name spells through the file's own export object (CommonJS `exports.kickOff` → `kickOff`, with
   * the local name an export statement gives it), or null, also where the site's own scope binds that name to another value (`const exports = new Map()`). Sets `CallInfo.ownExport`: the call is of this file's export, whatever its leaf is called.
   */
  ownExportOf?(node: Node, name: string): { name: string; local?: string } | null;
  /**
   * Whether a call is spelled through a function verb (`parent.refresh.apply(this, args)`): the row names the function
   * value the call runs, held by a member whose owner the site does not state. Sets `CallInfo.throughVerb`, which keeps
   * the linker from matching a dotted name by its leaf alone. The answer is the verb the site wrote (`"call"`,
   * `"apply"`), or `false`: the linker reads a bare receiver's member of that name only.
   */
  throughVerbAt?(node: Node): false | "call" | "apply";
  /**
   * The local names a declaration binds from what a call returns (`const { save } = useClubActions()`,
   * `const [rows, refresh] = useMatches()`): a function the factory hands back, so a name handed on
   * from there (`onClick={save}`) is kept for the factory's module to answer.
   */
  destructuredFromCall?(node: Node): string[] | null;
  /**
   * Classify auto-imported globals before import lookup (e.g. Vue compiler
   * macros). Return the cross-file target, or null to fall through.
   */
  classifyAutoImported?(callName: string): { target: string } | null;
  /**
   * Whether a dotted call is an HTTP request by the way its client is shaped,
   * where its name alone would read as something else (a tRPC client's
   * `trpc.club.byId.query(…)` is a request, though `query` is a database
   * verb). `imports` are the file's own. Asked only after the call's own
   * imports and definitions are ruled out, and a database client root still wins.
   */
  isApiCallShape?(callName: string, imports: readonly ImportInfo[]): boolean;
  /**
   * Alternate import-map keys to try for a qualified call's root, in order
   * (e.g. Java `userService` → `UserService`). Matches classify as INFERRED.
   */
  qualifiedRootCandidates?(root: string): readonly string[];
  /**
   * The type a call's receiver EXPRESSION evaluates to, when the expression
   * says so itself — a service-locator lookup chained straight into the call
   * (`app(Mailer::class)->send()`, `sp.GetRequiredService<IMailer>().Send()`).
   * Called for every call node, so it must bail out cheaply on the receiver's
   * node type. Sets `CallInfo.receiverType` / `receiverQualifier`.
   */
  receiverTypeOf?(node: Node): { type: string; qualifier?: string } | null;
  /**
   * The name a dispatching call routes on (`dispatch('contacts/get')` →
   * "contacts/get"), or null. Called for every call node: bail out cheaply —
   * `name` is the call's name as read, so most calls can be ruled out before
   * touching the tree. Sets `CallInfo.key`.
   */
  keyOf?(node: Node, name?: string): string | null;
  /**
   * The argument expressions a call passes, as written, or null. Called for every
   * call node: bail out cheaply, and report only the calls a project pass needs
   * (the output keeps them). Sets `CallInfo.args`.
   */
  argsOf?(node: Node): string[] | null;
  /**
   * For a call on a record of call results read at a key known only at run time (`stores[props.kind].actions.createOne()`),
   * where that key comes from, or null. Called for every call node: bail out cheaply. Sets `CallInfo.indexOrigin`.
   */
  indexOriginOf?(node: Node, name: string): import("./analysis.js").CallArgOrigin["origin"] | null;
  /**
   * How many arguments the call passes (a trailing lambda counts): in a
   * language with overloading the linker picks the overload whose arity
   * accepts it, and the patch check compares it with the definitions. Null
   * when it cannot be told (a spread argument). Sets `CallInfo.argCount`.
   */
  argCountOf?(node: Node): number | null;
  /**
   * Where the call's arguments come from, when the plugin can tell for at
   * least one: a literal, the enclosing function's parameter, a route or
   * query parameter of the current URL. Sets `CallInfo.argOrigins`; read by
   * the `paramOrigins` project pass.
   */
  argOriginsOf?(node: Node): import("./analysis.js").CallArgOrigin[] | null;
  /**
   * What each argument of the call is, as its expression states it — a
   * literal's canonical type, `new X(…)`, a class literal, a variable by name
   * (`@name`), a lambda's arity and void-ness (encoding on `CallInfo.argKinds`).
   * Null when the call passes nothing or nothing is known. Called for every
   * call node: bail out cheaply. With `overloadTypeKey`, the linker picks the
   * overload whose parameter types the arguments fit best.
   */
  argKindsOf?(node: Node): string[] | null;
  /**
   * A declared parameter or variable type as the overload chooser compares it
   * with an argument kind: primitives and their boxes folded to `int`, `long`,
   * `short`, `byte`, `float`, `double`, `char`, `boolean`, `string`; the
   * language's top type to `object`; a functional type to `->N:void` /
   * `->N:value` (`Runnable`, `Supplier<T>`, `Action<T>`, `() -> Unit`); any
   * other type to its simple name without type arguments. Idempotent on its
   * own output.
   */
  overloadTypeKey?(type: string): string;
  /**
   * Whether a type, as written or as `argKindsOf` states it, is a primitive or the box of one; undefined for any other type.
   * Stated by a language that looks for an overload taking every argument as it is, inherited ones included, before one that
   * boxes or unboxes an argument (Java): `add(int)` of the superclass is called before the class's own `add(Number)`, and
   * `put(Object)` before `put(int)` for an `Integer`. Its `argKindsOf` then states a box by its own name (`Integer`), which
   * `overloadTypeKey` folds. With `strictArity`, so that a class's only method of the name is judged too. Unset: the language has no such order, and a box is its primitive everywhere.
   */
  valueForm?(type: string): "primitive" | "boxed" | undefined;
  /**
   * What the operators of a library type hand the function passed to them, as written, one entry per argument: `Page<Club>`,
   * `List<Club>` → `["Club"]`, Java's `Map<String, Club>` → `["String", "Club"]`. Null for any other type. Read for a method reference's argument (`CallInfo.handed`) before `collectionElementOf`, which
   * states what a loop over the type gives.
   */
  handedArguments?(type: string): string[] | null;
  /**
   * A generator (`res <- league.update(club)`, a local stated `awaited`) binds the one type argument of a project's own generic
   * wrapper the callee declares (`Box[Update]` binds `Update`): the wrapper is a monad the comprehension runs through (Scala).
   * Unset where an `await` of a non-async declared result yields the result itself.
   */
  generatorBindsElement?: boolean;
  /**
   * What a member of a library type returns, as a declared type, where the language's libraries keep the wrapper
   * (`ConnectionIO[Club]` mapped is `ConnectionIO[_]`, `OptionT[F, Club].value` is `F[_]`): `type` as declared, `member` the
   * bare name. The overload pass asks it for an argument whose chain ends in the library, never for a type of the project.
   * `handed` is what the lambda the member is handed returns, where the chain states it (`ids.traverse(=>RClub.remove())`);
   * `type` is then empty when the receiver's is unknown and no class of the project declares the member. It is empty, with no
   * `handed`, for a call nothing else types: only a member every value has with one result (Java `toString()`) answers that.
   * Null (or unset) where the result is not known: the argument then stays unknown.
   */
  libraryMemberResult?(type: string, member: string, handed?: string): string | null;
  /**
   * Members whose value is never of the type they are read from (Swift's `rawValue`: no `Kind` is the raw value of a `Kind`).
   * An overload that hands one of its own parameter on to a namesake calls a sibling, never itself, and any other member read
   * there without a call says nothing of which (`paint(view.parent)`). Unset: every member read counts as converting, as a
   * call does (Scala writes `n.toString` without parentheses).
   */
  convertingMembers?: ReadonlySet<string>;
  /**
   * What a static method of a library class returns, as a declared type (Java `Path.of(name)` is a `Path`), for an argument
   * written so. Asked only for a capitalized name the project declares no class of. Null where not known.
   */
  libraryStaticResult?(owner: string, member: string): string | null;
  /**
   * An argument list may be handed to what a call or a getter read returns (Scala `rows(m)(0)`, `guard { … }` on
   * `def guard: Guard`): `members` are the methods a class declares for it (`apply`), `never(type)` whether a declared type no
   * project class answers to takes none (`Unit`, `Int`); `ownType` says whether the project gives a name a type of its own. An overload that declares fewer lists than a call writes then stays
   * one the call may mean. `takes(type)`, where stated, is the one list a declared library type takes, as declared types
   * (`String`, `List[Club]`: one `Int` index): a getter whose result is that type is no call's whose arguments misfit it.
   * Of a property (`FunctionInfo.property`) it says whether a call of its name may hand arguments to its value; one that may
   * not is no candidate of the call. Beside `isFunctionType` its `members` say which classes' values are callable. Unset: a call's lists are all its callee's.
   */
  resultApplication?: { members: readonly string[]; never(type: string, ownType?: (name: string) => boolean): boolean; takes?(type: string): readonly string[] | undefined };
  /**
   * A method written inside another method of its class is that method's own (an anonymous instance's member, a local
   * `def`): a bare call reaches it only from inside the instance's body where `FunctionInfo.localTo` states it, else
   * the method written around it, and there before the class's namesakes (Scala). Unset where such a span is a clause of one function or a method another class is given.
   */
  enclosedMethodsAreLocal?: boolean;
  /**
   * The language ranks the conversions an argument may take to a parameter (C++): an exact match beats a promotion
   * (`char` → `int`, `int` → `long`, `float` → `double`), which beats a conversion (`int` → `double`). Without it
   * every widening is as good as another and a call two overloads accept stays a tie.
   */
  conversionRanks?: boolean;
  /**
   * With `conversionRanks`: the overload keys an argument converts to besides the widenings core knows (a user-defined
   * conversion, such as C++ `basic_string` to `string_view`), ranked assignable, below an exact match.
   */
  convertsTo?: Readonly<Record<string, readonly string[]>>;
  /**
   * A class is built implicitly from the one argument of its constructor (C++ converting constructors: `Club(const char*)`
   * takes `"Rovers"` where a `Club` is declared): an argument of that parameter's key fits a parameter of the class as
   * unknown, never impossible, so an overload taking the class stays a candidate beside a template parameter the
   * argument also fits. A constructor stated `FunctionInfo.noConversion` builds none. Unset where only a subtype is passed for a class.
   */
  convertingConstructors?: boolean;
  /**
   * Every class can be built from a value of itself without declaring how (C++ copy and move constructors): a construction
   * from one argument of the class's own type that none of its constructors takes links the class, never one of them.
   */
  implicitCopies?: boolean;
  /**
   * With `conversionRanks`: the primitive keys any of which converts implicitly to any other (C++ arithmetic types:
   * `int` to `char`, `double` to `int`), ranked a conversion, below every widening and promotion core knows, above no
   * other. A key outside the list never converts.
   */
  convertsAmong?: readonly string[];
  /**
   * With `convertsAmong`: each unsigned primitive key's signed twin (C++ `uint` to `int`). An unsigned key fits as its twin
   * does, a conversion at best where the two keys differ (`int` to `unsigned`, `unsigned` to `long`), so sign never makes a
   * legal widening impossible; a narrowing stays one (`ulong` to `uint`).
   */
  signedTwin?: Readonly<Record<string, string>>;
  /**
   * Whether an `overloadTypeKey` result is a placeholder the compiler deduces (C++ `auto`, `decltype(x)`), so a variable
   * declared with it states no type; a check that reads a declared type as impossible (a call's misfit) leaves it unknown.
   */
  placeholderType?(key: string): boolean;
  /**
   * Whether a parameter written so (`FunctionInfo.params[].typeAsWritten`: C++ `std::initializer_list<T>`) deduces its
   * template parameter from a braced list argument (`{a, b}`, kind `{}`). A braced list deduces nothing in any other
   * parameter a template parameter of the function types (`const Range&`, `const tuple<T...>&`), so the overload pass drops
   * that overload from a call passing one. Unset: a braced list says nothing about an overload.
   */
  bracedListType?(written: string): boolean;
  /**
   * A closure or lambda argument (`CallInfo.argKinds` `->N`) takes only a parameter typed as a function: a project interface
   * that declares one method fits it (ranked above a type nothing is known of), a project class that is not abstract never
   * does (Groovy: `value("key") { … }` is `value(String, Action)`, never `value(String, KickoffOptions)`). `"functions"`: no
   * interface fits it either, only a function type (Swift); a type nothing declares may be an alias of one. Unset: a closure
   * argument says nothing about a parameter's class.
   */
  closureFitsFunctionalTypes?: boolean | "functions";
  /**
   * Whether a parameter written so takes only an argument of its own type or a subtype, never a converted one (C++: a
   * pointer, `Boot*`): a bare call whose variable argument is plainly another type then links nothing (the linker's
   * `directCallMisfit`). Unset: no bare call is checked.
   */
  misfitCheckedParam?(typeAsWritten: string): boolean;
  /**
   * What a template argument a call writes (`CallInfo.templateArgs`, as written) is: a `type` (`std::string`, `int`, `Box<T>`), a
   * `value` (`&kick`, `3`, `true`) or null where it cannot tell (a bare name may be a constant or a type). With
   * `FunctionInfo.templateParameterKinds`, a call writing template arguments no longer reaches a function whose head cannot
   * take them.
   */
  templateArgumentKind?(written: string): "type" | "value" | null;
  /**
   * Whether a parameter written so is a pointer to const (`const Car*` true, `Car*` false, `Car` or `const Car&` null: no
   * pointer), the linker's way to tell two overloads apart that differ only there (`CallInfo.argPointee`). Unset: no
   * overload is told apart by the constness of a pointee.
   */
  pointeeConst?(typeAsWritten: string): boolean | null;
  /**
   * What a parameter written so takes by reference (C++ `const Kit&` `readonly`, `Kit&` `named`, `Kit&&` `temporary`) and the
   * type under the reference (`Kit`); null for one taken by value. Overloads whose parameters differ only in the binding are
   * told apart by what the arguments are as values (`CallInfo.argValues`). Unset: no overload is told apart so.
   */
  parameterBinding?(typeAsWritten: string): { binding: ValueBinding; referent: string } | null;
  /**
   * What an alias's type as written holds (`TypeAliasInfo.type`): a value (`const Kit`), a reference (`const Kit&`) or a
   * pointer (`Kit*`, `std::shared_ptr<const Kit>`), and whether what is held, or reached through it, is only read. Null where
   * the text does not say (`std::add_const_t<Kit>`, a function type). A variable declared with an alias is told read-only or
   * changeable by it (`CallInfo.objectValue`, `argValues`). Unset: such a variable is only known to be named.
   */
  aliasedValue?(typeAsWritten: string): AliasedValue | null;
  /**
   * The template parameter a parameter written so forwards (C++ `T&&` → `T`), else null: where nothing types the parameter it
   * takes a temporary (`std::string(x)`) as it is, before any overload that converts one. The overload pass then ties the two:
   * whether a constraint of the template refuses the argument is not stated. Unset: such a parameter is unknown to every argument.
   */
  forwardedParameter?(typeAsWritten: string): string | null;
  /**
   * Whether a parameter type, as written, takes a function (Swift `() -> Void`): where labels bind, a trailing closure fills such
   * a parameter before a later one. Unset: a parameter with a default always gives way to the one after it.
   */
  isFunctionType?(type: string): boolean;
  /**
   * The class a super call's head names as where the member lookup starts (`super(Club, self)` → `Club`), or null where it names
   * none (`super()`): the walk starts at the bases of that class, not the caller's. Unset: a super call starts at the caller's class.
   */
  superStartClass?(head: string): string | null;
  /**
   * The reading states the argument count of every call it can count (`CallInfo.argCount`), so a call it states none for
   * (a pack expansion, a macro's arguments, a text the regex fallback could not count) may mean any overload of the name,
   * and so may one whose approximate count (`argCountApproximate`) fits none: the overload pass rests its link on one as a
   * tie of them all (`SymbolLink.overloadsFit`, AMBIGUOUS). Unset: such a call keeps the link where the linker put it.
   */
  uncountedCallsTie?: boolean;
  /**
   * Name lookup stops at the class that declares the name (C++: a derived class's `handle` hides every `handle` of its
   * bases): a call whose argument count none of that class's overloads accepts reaches no base's overload, so the linker's
   * overload pass drops it instead of climbing into the supertypes. Unset: the supertypes' overloads stay candidates.
   */
  hidesInheritedOverloads?: boolean;
  /**
   * A bare name is looked up from the caller's namespace outwards and, beside that, in the namespaces of the arguments'
   * classes (C++): the namesakes of one file are narrowed to those of the nearest namespace, with the ones a `using` or an
   * argument may bring in. Unset: every namesake of the file stays a candidate.
   */
  argumentDependentLookup?: boolean;
  /**
   * The overload is chosen by what the arguments are when the call runs (Groovy), not by their declared types: a call through
   * an interface may run an overload only the implementing class declares. Unset: such a call means one the interface declares.
   */
  overloadsChosenAtRuntime?: boolean;
  /**
   * The keys (`overloadTypeKey` results) of the library types a value argument's key may be passed as, besides its own key
   * and the top type: Java `string` → `CharSequence`, `Comparable`, `Serializable`. A value argument fits no other library type
   * (`new Failure(log, "text")` never takes a `Throwable`), so the overload pass reads such a parameter as impossible, not
   * unknown. Undefined for a key the language does not state: its library parameters stay unknown. Unset: all stay unknown.
   * The key `[]` asks for any array (`Object[]`): what one may be passed as besides an array and the top type.
   */
  valueSupertypes?(valueKey: string): readonly string[] | undefined;
  /**
   * Per value key, the library type it is and the library interfaces a class conforms to so that a literal of the key can be
   * written for it (Swift `string`: `String`, `ExpressibleByStringLiteral`). A value fits, as unknown, a project interface an
   * extension of its type conforms to (`extension String: Badge`) and a project class conforming to one of `literals`.
   * Unset: a value fits no project class but one it builds (`convertingConstructors`).
   */
  valueConformances?: Readonly<Record<string, { readonly type: string; readonly literals: readonly string[] }>>;
  /**
   * The reading states neither type aliases nor associated types (`FileAnalysis.typeAliases`), so a type name the project
   * declares no class of may stand for any type: a variable of it, or a parameter of it, is unknown to the overload pass
   * beside every other type. Unset: it is a library's type, which no class of the project takes.
   */
  undeclaredTypesUnknown?: boolean;
  /**
   * The keys (`overloadTypeKey` results) of the library supertypes of a library class the language knows, besides the top
   * type: Java `NoSuchElementException` → `RuntimeException`, `Exception`, `Throwable`, `Serializable`. An argument of that
   * class, or of a project class whose supertypes reach it, fits each listed key as a subtype does (assignable), so
   * `new Failure(log, e, args)` takes the `Throwable` overload over the `Object...` one. A listed class is one no value
   * argument converts to: a literal or primitive fits its parameter as impossible. Undefined for a class the language does
   * not state, which stays unknown. Unset: every library class stays unknown.
   */
  libraryAncestors?(typeKey: string): readonly string[] | undefined;
  /**
   * The type a call-chain argument (`CallInfo.argKinds` `.…`) names by the language's naming conventions where the linker
   * cannot type it (a library call's result): a getter named for its type (`.cs.getTime(12)` → `Time`), a static factory
   * of a class (`.Time.valueOf("")` → `Time`). Only confirms an overload whose parameter has that type, against a library
   * overload of the name (`unconfirmedBy`); it never chooses one. Null where the text names none.
   */
  resultTypeHint?(kind: string): string | null;
  /**
   * Whether an `overloadTypeKey` result that is no project class still names a known type (C++: every name, the
   * project's type macros, function-local aliases and template parameters being facts the check skips), not a name that
   * may stand for anything. Unset: such a name is unknown.
   */
  knownForeignType?(key: string): boolean;
  /**
   * A call states the template arguments of its callee (`CallInfo.templateArgs`) and a definition the ones it
   * specializes (`FunctionInfo.specializedOn`): the linker chooses the specialization they name, the keys compared
   * through `overloadTypeKey`.
   */
  explicitSpecializations?: boolean;
  /**
   * The language has no overloading — a second definition of a name is an
   * overload signature, a typing stub or a conditional redefinition, not a
   * body to choose (TypeScript, Python, PHP): calls are not split by their
   * argument count, and the linker never picks a definition by it.
   */
  noOverloads?: boolean;
  /**
   * The language gives no type a second name (Java: no alias, no renaming import): two types keyed apart
   * (`overloadTypeKey`) are two types, never one spelled in two ways.
   */
  noTypeAliases?: boolean;
  /**
   * A call must match a declared arity, every default and varargs parameter being read from the declaration (Java,
   * Pascal): a call fitting no definition of the name (`format()` beside `format(int level, String... args)`) is linked
   * to none, a lone definition included.
   */
  strictArity?: boolean;
  /**
   * An extension's receiver is never passed as a call's first argument (Kotlin: a bare `decode(node, type, context)`
   * inside `fun Decoder.decode(node, type)` runs on the implicit receiver): the arguments fill the parameters after the
   * receiver alone. Unset, a plain call may pass it first (C# `Total(club, 3)` of `Total(this Club c, int n)`).
   */
  receiverNeverPassed?: boolean;
  /**
   * An explicit import of a name (`import org.thirdparty.whistle`, an alias included) binds a bare call over a top-level
   * function the file declares itself (Kotlin: explicit imports rank above the package's own declarations). Unset, the
   * file's own function wins (`classifyCalls` step 1: Python's later `def` rebinds the import).
   */
  importsBindOverOwnFunctions?: boolean;
  /**
   * Whether the language refuses an argument of the kind `kind` (an `overloadTypeKey` key or `null`) where a parameter is
   * written `paramType`, as far as its own rules say (Kotlin: `null` for a type without `?`, a `Double` for a `Float`);
   * undefined leaves it to the widenings and supertypes core knows. Read where an explicit import may take a call
   * (`importsBindOverOwnFunctions`), and by the overload pass for `null` (one a value-keyed parameter does not refuse, Java
   * `Integer`, C# `int?`, both keyed `int`, stays possible there) and for a closure (`->N`, `openNames` the
   * type parameters of the overload's function and class and the project's aliases of a tuple: Swift's `{ a, b in … }` fills a `((Club, Int)) -> Void`).
   * Java's `Object` takes no closure, as a parameter and as a variable tail's element.
   * Also for a type passed as a value (`X.Type`, Swift's `String.self`), where `openNames` holds the type parameters in
   * sight of the call and of the overload and the project's aliases too, and `declared` says whether the project declares a type.
   */
  refusesArgument?(kind: string, paramType: string, openNames?: ReadonlySet<string>, declared?: (name: string) => boolean): boolean | undefined;
  /**
   * Of two overloads a `{ }` ties, one that writes a function of no parameters (`() -> Void`) and one it fills only by a type
   * parameter standing for `Void` (`(T) -> Void`): whether the first is called whatever the closures' bodies do. `written` and
   * `open` are the types the two write for the call's closure arguments, in order. Unset: the tie stands.
   */
  emptyClosurePicks?(written: readonly string[], open: readonly string[]): boolean;
}

/**
 * The STATIC tier of a language plugin — the cheap pure data the registry
 * aggregates eagerly for every plugin, before (and without) loading any plugin
 * body: file-extension ownership, grammar locations, framework-detection
 * rules, import-resolution string lists. Lives in `plugins/<dir>/manifest.ts`,
 * which must stay a leaf module importing only types and the plugin's
 * `frameworks.ts`. Everything heavy (extractors, regex specs, AST hooks)
 * belongs on `LanguagePluginMeta`, whose module is loaded lazily per language
 * via `ensureLanguagesLoaded`.
 */
/** Tests to run: a test file, and the test functions in it a change reaches (empty = the whole file). */
export interface TestTarget {
  file: string;
  /** As the symbol linker spells them: `test_total`, `OrdersTest.createsOrder`, `TestParse`. */
  names: string[];
  /**
   * The tests among `names` the extractor marked, one each: the title path a runner's name filter
   * selects it by (`["league", "builds"]` for `it("builds")` inside `describe("league")`; a hook's
   * is its suite's, empty for a hook of the whole file), and the line it is declared on (what a
   * runner filtering by line takes, `rspec spec/club_spec.rb:12`). Absent when none is marked.
   */
  cases?: Array<{ path: string[]; line: number; hook?: true }>;
  /** Suite types the file runs → the runner function that runs each (`FileAnalysis.testSuites`). Absent when none is stated. */
  suites?: Record<string, string>;
}

/** What a test command is built from besides the tests: the project's packages and the manifests declaring them. */
export interface TestCommandContext {
  /** Every declared package name (`vitest`, `pytest`, `rspec`). */
  packages: ReadonlySet<string>;
  /** Basenames of the manifests packages are declared in (`pom.xml`, `build.gradle.kts`, `package.json`). */
  manifests: ReadonlySet<string>;
  /** The test commands the project's root files state (`ProjectAnalysis.projectCommands`, kind `test`) with where each was read. */
  projectTests?: ReadonlyArray<{ command: string; source: string }>;
  /** Test targets a manifest gives a directory of their own (`ProjectAnalysis.testTargets`): a file below `dir` belongs to the target. */
  testTargets?: ReadonlyArray<{ name: string; dir: string }>;
}

/** One translation unit of a compilation database: what its compiler command line states, paths as written. */
export interface CompileUnit {
  /** The source file, as written (absolute, or relative to `directory`). */
  file: string;
  /** The directory the command ran in; relative paths of the entry are from here. */
  directory: string;
  /** `-iquote` directories: searched for `#include "x"` only. */
  quoteDirs: string[];
  /** `-I` directories, in order. */
  includeDirs: string[];
  /** `-isystem` / `-idirafter` directories, searched after `-I`. */
  systemDirs: string[];
  /** `-D` and `-U` in command-line order. */
  macros: Array<{ name: string; value?: string; undefined?: boolean }>;
}

/** A compilation database a language's toolchain writes: where it sits and how its entries read. */
export interface CompilationDatabaseSpec {
  /** Files looked for at each sub-project root (`compile_commands.json`, `build/compile_commands.json`). */
  files: readonly string[];
  parse(text: string): CompileUnit[];
}

/** The macros a translation unit's command line sets, in order: what a parser front end judges `#ifdef` by. */
export type BuildMacros = ReadonlyArray<{ name: string; value?: string; undefined?: boolean }>;

/** What a plugin's import resolver may ask of the project (`LanguagePluginManifest.resolveImport`). */
export interface ImportResolveContext {
  /** Every analyzed file, posix paths from the project root. */
  files: ReadonlySet<string>;
  /** The file declares a function, class or type of that name. */
  declares(file: string, name: string): boolean;
  /** The files declaring a function, class or type of exactly that name (`declares` asked of every file), in path order. */
  declaredBy?(name: string): readonly string[];
  /** The sources of the file's own wildcard imports (`pub use chat_sql::*`, `from x import *`). */
  globImportsOf(file: string): readonly string[];
  /**
   * The import of `file` that binds `name` (`pub use inner::sweep` → `{ source: "inner", name: "sweep" }`,
   * `name` being what the imported module calls it); null when none does.
   */
  namedImportOf?(file: string, name: string): { source: string; name: string } | null;
  /**
   * The directory (from the analysis root) of the repository's package an ecosystem's manifest names so
   * (`cargo`, `league-clubs` → `rust/crates/clubs`); null when none or two do. Absent when the caller
   * knows no sub-projects.
   */
  packageRoot?(ecosystem: string, name: string): string | null;
  /** The file's `FileAnalysis.pathReferences`, as its plugin wrote them (Rust `mod:pitch`, `path:gen/parts.rs`). */
  pathReferencesOf?(file: string): readonly string[];
  /** `build()`'s result for `key`, built once per context: what a hook derives from the whole project. */
  memo?<T>(key: string, build: () => T): T;
}

/**
 * Where a language's toolchain finds the module a bare import names, as the project's own build files
 * state it. Pure data and a pure parser: it lives on the static manifest.
 */
export interface ModuleSearchPathSpec {
  /** Build files read at each sub-project root (`*.dproj`), literal names or globs with `glob`. */
  files: readonly string[];
  glob?: { deep: number; limit: number };
  /**
   * What one build file says, paths as written relative to the file's own directory: `dirs` searched in
   * order for a module a bare import names (Delphi `DCC_UnitSearchPath`, Lazarus `OtherUnitFiles`), and
   * `files` that are the module their name says for the whole project (a `.dproj` `DCCReference`).
   * `conditionalDirs` are searched only for some platform or configuration (a `.dproj` group conditioned on
   * `$(Platform)`): which one applies is the build's, so a module two of them hold decides nothing.
   */
  parse(text: string, path: string): { dirs: string[]; files: string[]; conditionalDirs?: string[] };
  /**
   * An import that names its module and that module's file (Pascal `uses Garage in 'Win\Garage.pas'`,
   * read as a path source with the module as its one specifier) fixes the file for the whole sub-project.
   */
  pathImportsPin?: boolean;
}

/** A step of a receiver chain a declared type is taken apart by: a call, a member read or an index read (`x[i]`). */
export interface ValueHop {
  name: string;
  call: boolean;
  index?: boolean;
}

/** A type made of other types: the kind of the whole, under a name of the plugin's own, and the types in the order written. */
export interface ComposedType {
  wrapper: string;
  parts: string[];
}

/** What `ValueOutHook.at` found: the type the hop yields, and the head of the declared type (a project class of that name shadows it). */
export interface ValueOut {
  type: string;
  wrapper: string;
  kind: "wrapper" | "element";
}

export interface ValueOutHook {
  /** Whether the hop could take a value out of a declared type at all (a cheap gate before any declaration is read). */
  takes(hop: ValueHop): { wrapper: boolean; element: boolean } | null;
  /** The value the hop takes out of `declared`, as written; null for any type or hop it does not read. */
  at(declared: string, hop: ValueHop): ValueOut | null;
  /** The member an index read `x[i]` calls (Kotlin `get`): where no hop takes an element, the chain follows that member's declared return type. Set only where the language reads index steps. */
  index?: string;
  /** Set where an index read over a declared array type yields its element and no indexer member exists (Java); the step is read only then. */
  arrayIndex?: true;
}

export interface LanguagePluginManifest {
  language: Language;
  /**
   * Where the toolchain looks for a module a bare import names when two files of the project answer to it
   * (`Win/Garage.pas` and `Posix/Garage.pas`): read from the build files at each sub-project root
   * (`core/module-search-paths.ts`). Unset: the generic path rules decide.
   */
  moduleSearchPaths?: ModuleSearchPathSpec;
  /**
   * The compilation database the project's build writes (`compile_commands.json`): per translation unit its
   * include directories — an `#include` searches them in the compiler's order before core's suffix fallback — and
   * its macros, which pick the live arm of `#ifdef`/`#if defined()` where the macro's state is known
   * (`core/compilation-database.ts`). Headers are never entries of it.
   */
  compilationDatabase?: CompilationDatabaseSpec;
  /**
   * The project file an import names, for a language whose imports name
   * modules by a path of its own (`crate::util`, `other_crate::persistence`):
   * the import index asks this before its generic path rules. `specifier` is
   * the name bound when the caller has one; null when the module is not the
   * project's. Leaf code: it reads only `ctx`.
   */
  resolveImport?(importingFile: string, source: string, specifier: string | undefined, ctx: ImportResolveContext): string | null;
  /**
   * The modules a file declares below itself, name → file (Rust `mod contract;` in `home.rs` is `home/contract.rs`):
   * in that file the bare name is that module, never a namesake beside it or in a neighbour's folder. A name whose
   * file is not among `files` is left out. For a language that declares its modules in source; where a folder merely
   * shares a file's name (Lua, Ruby, TypeScript) nothing says so. Leaf code.
   */
  childModules?(importingFile: string, imports: readonly ImportInfo[], files: ReadonlySet<string>): ReadonlyMap<string, string>;
  /**
   * The language's imports name a declared module, not a path (Elixir `alias League.Clubs.MatchReport`): `resolveImport`
   * answers by declaration, and where a caller reads an import by the generic path rules alone they keep their
   * path and name readings, which a path-spelling language's own rules switch off.
   */
  importsNameDeclarations?: true;
  /**
   * The directory an import's path is confined to, for a language whose path can start from the importer's own
   * unit (`crate::garage::Garage` is the importing crate's, never another crate's): a class the import binds is
   * declared at or below it, else the import names none and a namesake elsewhere is no answer. Null when the
   * path is not so rooted. Leaf code: it reads only `ctx`.
   */
  importConfinement?(importingFile: string, source: string, ctx: ImportResolveContext): string | null;
  /**
   * Whether code in `fromFile` is inside the module `scope` (`FunctionInfo.restrictedTo`, `ClassInfo.restrictedTo`) that a
   * member or a type declared in `declaringFile` is kept to; an empty `scope` is the declaring file's own module. The
   * linker asks it before a type name means a declaration and before a call takes a member; true whenever the files do
   * not settle it. Leaf code: it reads only `ctx`.
   */
  seesRestrictedMember?(declaringFile: string, scope: string, fromFile: string, ctx: ImportResolveContext): boolean;
  /**
   * The name a function carries in `targetFile` when an import path reaches it through a module the file declares
   * inline (Rust `use crate::util::pitch::helper` into `mod pitch { fn helper }` of `util.rs`, which the plugin names
   * `pitch::helper` when the file has a namesake): `name` is the imported name, as the module declares it. Null when
   * the path names no inline module of the target. The linker takes it only where the target file has a function of
   * that name. Leaf code: it reads only `ctx`.
   */
  importedItemName?(importingFile: string, source: string, name: string, targetFile: string, ctx: ImportResolveContext): string | null;
  /**
   * The directory a package import names, for a language whose import path is
   * the package's own name plus its directory (`importsNameDirectories` — a Go
   * import is the go.mod module path, then the directory under that module):
   * the directory from the analysis root; null when the import is no package
   * of this repository (the standard library, a download); undefined when the
   * packages cannot say (no manifest declares a name), and core falls back to
   * matching the import's trailing segments against directory names.
   * `packages` are this repository's packages of the language's ecosystems;
   * where several of them carry the import's name equally well, the first
   * listed is taken (core tells such a tie by asking with the list reversed).
   * `hasDirectory` says whether an analyzed file lies directly in a directory.
   * Leaf code.
   */
  packageDirectory?(importingFile: string, source: string, packages: readonly PackageRoot[], hasDirectory: (dir: string) => boolean): string | null | undefined;
  /**
   * The names an unaliased import of a directory of this repository binds, given the spellings the extractor read
   * from the path alone (`ImportInfo.specifiers`, several where a path's last segment may or may not be the name: Go
   * `club/v2`) and the package clauses the directory's files state (`FileAnalysis.packageClause`, test clauses
   * included). Null leaves the spellings as read. Core asks it only for an import of several spellings that
   * `packageDirectory` resolves to a directory holding analyzed files. Leaf code.
   */
  importBindingNames?(specifiers: readonly string[], clauses: ReadonlySet<string>): string[] | null;
  /**
   * The project file an import names by the language's own rules, the path
   * from the analysis root: through a package of this repository by the name
   * its manifest declares (Dart `package:league/models/club.dart` → the
   * `league` package's `lib/models/club.dart`), or relative to the importing
   * file (`'club.dart'`). Null when the import names no file of the repository
   * (the SDK, a download), undefined when the rules cannot say and the generic
   * path rules decide. Asked by the symbol linker. Leaf code.
   */
  importedFile?(importingFile: string, source: string, packages: readonly PackageRoot[]): string | null | undefined;
  /**
   * An import source that names a member of a type another language declares, in that language's own namespace
   * and not as a file (an LWC `@salesforce/apex/ClubController.getClubs` → the Apex method
   * `ClubController.getClubs`): the language the type is declared in, the type and the member. A call of the name
   * the import binds links to that member where the project declares it in a file of that language, whatever the
   * importer's family — the one place a link crosses families. The project may hold no file of that language: core
   * then has its manifest and no plugin, and the call stays unlinked. Leaf code: it reads only `source`.
   */
  foreignImportTarget?(source: string): { language: Language; type: string; member: string } | null;
  /**
   * The files a file reaches without importing them, for a language whose
   * loader finds a file by the constant it defines (Rails' Zeitwerk:
   * `Club::MatchReport` → `club/match_report.rb` under an autoload root): the
   * files the constants this analysis names are loaded from. The symbol linker
   * reads them as the file's imports. `filesEndingWith(suffix)` lists the
   * analyzed files whose path is `suffix` or ends with `/suffix`. Leaf code.
   */
  autoloadedFiles?(analysis: FileAnalysis, filesEndingWith: (suffix: string) => readonly string[]): readonly string[];
  /**
   * Type names the language's platform declares as function types (Java/Kotlin `Consumer`, `Supplier`, `Runnable`):
   * a held value written with one is a function unless the project declares a class of that name nearer than the
   * platform's. `names` are the simple names; `implicit` are the ones a file names with no import (`java.lang`'s).
   * A plugin states an `invoke` with `ifFnType` for such a name and core's function-type question
   * (`judgePlatformFunctionType`) reads the file's imports, package and declared classes. Leaf data.
   */
  platformFunctionTypes?: { names: readonly string[]; implicit: readonly string[] };
  /**
   * How a class name written in code is looked up, for a language whose
   * lookup follows the namespaces lexically open where it is written (Ruby:
   * inside `module League; class Report` a bare `Helper` is
   * `League::Report::Helper`, then `League::Helper`, then `::Helper`; inside
   * the compact `class League::Report` it skips `League`). `pathOf` is the
   * full path a class or module of a file is declared at; `nesting` the paths
   * open at a line, innermost first, the top level left out. The symbol
   * linker takes a class called by its bare name only at the first path that
   * names one, never another namespace's class of that name. Leaf code.
   */
  lexicalConstants?: {
    pathOf(cls: ClassInfo, classes: readonly ClassInfo[]): string;
    nesting(classes: readonly ClassInfo[], line: number): string[];
  };
  /**
   * The classes the language itself has loaded before any project file runs, where a declaration of one at the top level
   * opens that class again instead of making a new one (Ruby `class Array … end`): constructing it runs the project's
   * code only where some declaration of it states the constructor. A class a library adds is not listed, since a
   * project that does not load it may declare its own.
   */
  reopenableClasses?: ReadonlySet<string>;
  /**
   * The call `module.function()` names a module by a lowercase atom the plugin read as a class (Erlang's
   * `-module(club)`): a receiver that no class of the project is called is a library's module, so a unique
   * project function of the same leaf is never what the call reaches (`lists.map`, `ssl.peercert`). Leaf code.
   */
  modulesAsReceivers?: boolean;
  /**
   * A class called through its name (`Garage::park()`) is bound only through
   * what the calling file states, for a language that looks class names up by
   * namespace (PHP): a class declared in the same file, one an import names
   * (`use App\Other\Garage;`, its alias, or a namespace prefix it names),
   * one in the file's own declared namespace, or a fully qualified name
   * (`\App\Other\Garage`). A namesake in another namespace is never the
   * class, nor is a project class where the language would look for one that
   * does not exist. `separator` joins a namespace's segments; the namespace of
   * a file is `FileAnalysis.declaredNamespace`. Leaf code.
   */
  classNamesByEvidence?: { separator: string };
  /**
   * Members a framework base class gives every subclass that return an
   * instance of the subclass, or a query that yields one (ActiveRecord `find`,
   * `find_by`, `where`, `first`): the linker types `club = Club.find(id)` and
   * `Club.where(…).first.name` on the subclass when no class of its chain
   * declares the member. `bases` are the framework classes as an `extends`
   * writes them; a project class reaching one through its own bases counts.
   * `members` return an instance; `queries` a query of the subclass that
   * answers the subclass's class-level methods (an ActiveRecord relation:
   * `Club.where(…).by_rank` calls the class method `by_rank`).
   */
  selfTypedMembers?: { bases: readonly string[]; members: readonly string[]; queries?: readonly string[] };
  /**
   * A method's name may end in `?` or `!` (Ruby `valid?`, `save!`): a call's
   * trailing mark is part of the name it calls (`disabled?` is not
   * `disabled`), never a mark on a nullable receiver.
   */
  marksEndNames?: boolean;
  /**
   * Names a call may put between a class and its member without leaving the class (`Referee.INSTANCE.whistle()`,
   * `Club.Companion.build()` — what the other JVM language's `object` and companion compile to): the call reaches
   * the member as `Referee.whistle`. A class that declares a member of that name itself keeps the longer reading.
   */
  classMemberHolders?: readonly string[];
  /**
   * A member read written without parentheses (`club.stadium`, `self.players`) may be a method the class declares
   * (Ruby has no property access): where the class lists no field of that name, the chain goes on from the method's
   * declared return type.
   */
  parenlessMemberReads?: boolean;
  /**
   * A property read written `club.stadium` runs the class's getter `getStadium()` (`isStadium()` for a boolean) where the class
   * lists no field of that name (Groovy): the getter names a read of `name` may run, in the order the language tries them. A chain
   * read off a construction or a call goes on from the first such parameterless getter's declared return type.
   * Unset: a member read that is no field decides nothing.
   */
  beanPropertyReads?(name: string): readonly string[];
  /**
   * The class a receiver's own name states, in a language whose locals carry
   * no declared type the linker can read (Ruby's `match_report.close!` →
   * `MatchReport`, Scala's `api` → `Api`): evidence for a unique-name method
   * link on a class of that name or ending in it (`ScoreApi`). Leaf code.
   */
  typeNamedByReceiver?(receiver: string): string | null;
  /**
   * Imports name a package (or a member of one) by its declared name, not a
   * file or a directory (Scala `import league.clubs.Club`, C# `using
   * League.Clubs;`): the symbol linker reads an import as the files whose
   * `FileAnalysis.packageName` it names — narrowed to those declaring the
   * member it names, when one does — and a file as seeing its own package and
   * the packages enclosing it.
   */
  importsNamePackages?: boolean;
  /**
   * With `importsNamePackages`: a module one file imports adds its extension members to every file of the importing module
   * (Swift looks members up in all modules the target has loaded). A file that does not import it itself then takes no other
   * overload as certain where that module's fits the call better.
   */
  importsReachWholeModule?: boolean;
  /**
   * Imports are spelled as the package a file declares (`import com.example.league.Club`) and
   * conventionally mirror the directories (Java, Kotlin): the symbol linker first looks for the ONE
   * file whose `FileAnalysis.packageName` is the import's package and which declares the member it
   * names, so a class in a directory that does not spell its package is found, and a namesake of
   * another package is not taken for it. Where no file or several qualify, the directory-spelled
   * resolution decides as before.
   */
  importsDeclaredPackages?: boolean;
  /**
   * A single-type import (`import org.thirdparty.Club`) binds the simple name over a class of that name in the file's own
   * package (JLS 6.4.1; Scala gives an explicit import precedence over another file's package member): when no project
   * file declares the imported class, the name is a library class and links no project namesake. Implied by
   * `importsDeclaredPackages`; a language whose imports spell a declared package (Scala) opts in alone.
   */
  singleTypeImportsShadowPackage?: boolean;
  /**
   * An import is read relative to the packages around the file and through the file's other imports, as a type named in it is
   * (Scala: under `package com.example`, `import league.Club` may be `com.example.league.Club`).
   */
  importsRelativeToPackage?: boolean;
  /**
   * A value may give a class another name, and an import may run through a value (Scala `val Checks = support.Checks` in a
   * package object, `import components.Clubs` of a parameter): a class whose package a file does not import may still be
   * the project's, and an import that finds no declared package proves no library.
   */
  valuesRenameTypes?: boolean;
  /**
   * A type an import lists binds that name in the file over a project type of the same name (Rust `use
   * stadium::HttpClient;`): where the import leads to a library, the name links no project type. Implied by
   * `importsBindNames`; not for a language whose import binds the module's own name only (Swift, Go). Read through
   * `importedLibraryClass`.
   */
  importedTypesShadow?: boolean;
  /**
   * The simple names of the library classes a file names with no import (Groovy's default imports: `java.io.File`,
   * `java.util.Date`, `groovy.lang.Closure`, …). A bare such name is the library's unless the file declares it, imports it
   * itself or through a class glob, or a project file declares it at top level (a package member can be the one meant);
   * a project class nested under the same name (`Fixtures.File`) is reached only by its path or its import, so the name
   * links no project class. Leaf data. Read through `importedLibraryClass`.
   */
  defaultImportedClasses?: ReadonlySet<string>;
  /**
   * A file sees another file's declarations only through an import, an export or a `part` (Dart: no package or
   * directory scope): a name that a project file declares but no import of the file reaches — transitively, with the
   * library's other parts — is a library's class (`Icon` of `package:flutter/material.dart` beside a project `Icon`),
   * and links no project class. Needs `importedFile`; no verdict where an import leads to a project path no analyzed
   * file holds, or past 4000 files.
   */
  typesOnlyThroughImports?: boolean;
  /**
   * With `importsNamePackages`: a type name is looked up as the C# compiler
   * does — in the file's own package, then each enclosing one, innermost
   * first, then among the packages the file imports (its own imports, a
   * `projectWide` import of any file of its sub-project, the sub-project's
   * `implicitImports`). The first level declaring the name decides; two
   * imported packages declaring it decide nothing. The same search types a
   * field, a property and a constructor parameter (`buildMemberTypes`), read
   * from the file that declares the member, and a qualified type's head is a
   * namespace inside an enclosing one before an alias the file declares for a
   * package (`M.Club` for `using M = Other.Model;` is the class that package
   * declares). A type's parts (`typesSpanFiles`) share one package (the block
   * holding each, `FileAnalysis.packageBlocks`): a namesake another package
   * declares is never a part of it.
   */
  nestedPackageLookup?: boolean;
  /**
   * A type written through its owner (`Right.Builder`, package left off) means the class declared inside `Right`'s
   * body, never a namesake nested elsewhere or a top-level one: `receiverTypeName` keeps the dotted owner path and
   * the linker resolves it through the owner's nested classes (line ranges, or `ClassInfo.nestedPath` for a
   * generated class or one on its owner's own line), refusing a path no owner bears out. An owner an import renames is read
   * under its own name, one two packages declare in the package the import or the text in front of it names (`league.Shop.Entry`),
   * and the file's own class of the leaf name never stands for a path another file's owner bears out. A type the owner
   * names for another (`ClassInfo.typeMembers`) is that one. Classes keep their bare names.
   */
  ownerPathTypes?: boolean;
  /**
   * A bare type name is looked up in the classes around the place it is written before the namespace, innermost
   * first (C#: inside `Pitch.Keeper` a bare `Mower` is `Pitch.Keeper.Mower`, then `Pitch.Mower`, then a top-level
   * `Mower`). Read only where the type's file declares the name twice: the linker then takes the twin at the first
   * owner path that holds one instead of whichever the file declares last. Leaf data.
   */
  enclosingTypesFirst?: boolean;
  /**
   * A class is named by its name and its number of type parameters (C#: `Outcome` and `Outcome<T>` are two classes, in one
   * file or in two). The count is `ClassInfo.typeParameters`; the linker takes a type written `Outcome<Club>` to the one of
   * one parameter and `Outcome` to the one of none (`core/arity-twins.ts`). A spelling no class has the count of, and one
   * nobody wrote (`var` over a library's result), is looked up by name alone. Leaf data.
   */
  typeParameterCountNamesClass?: boolean;
  /**
   * A bare name handed on (`CallInfo.passed`) never means a class (C#: in `Label(Kit)` the name is a value or a method group,
   * and `nameof(Kit)` builds nothing). A class of the name, or its constructor, is then no target of the `passes` link; one
   * the name is typed by, or a `CallInfo.nameOnly` site names, is linked as a `reference` from another file.
   * Unset where a class is a value or a constructor can be handed on (Python `map(Kit, sizes)`, Java `Kit::new`). Leaf data.
   */
  passedNameIsNoClass?: boolean;
  /**
   * With `ownerPathTypes`: namespaces are capitalized too, so a written path (`Example.League.Left.Builder`) may lead
   * with names no class bears. The linker tries each tail of it (`League.Left.Builder`, `Left.Builder`) and a path no
   * class owner bears out reads as the namespace-qualified leaf, as before — never refused, which `ownerPathTypes`
   * alone does where a package is lowercase and every capitalized name is a class.
   */
  ownerPathNamespaces?: boolean;
  /**
   * A class's `line`..`endLine` is the source block it is written in, so a class or function whose lines lie inside
   * it is declared in it (`class Left { class Builder {…} }`). Core then spells the nested declaration by its owner
   * path in `symbolLinks` and the like (`Left.Builder.build`, `core/owner-paths.ts`). Left off where a class's
   * lines are an envelope of members written apart (Go and C++ methods declared outside the type, Rust impls,
   * Swift extensions), for which containment says nothing.
   */
  lexicalClassRanges?: boolean;
  /**
   * Class lines are the block, as with `lexicalClassRanges`, but a nested class keeps its own name as its id unless the
   * file declares the name in two scopes (`Entry` in `HomeTable` and in `AwayTable`): only those, and their members, are
   * spelled by their owner (`HomeTable.Entry.show`). Not read where `lexicalClassRanges` is set.
   */
  twinClassesByOwner?: boolean;
  /**
   * With `lexicalClassRanges`: a class written in another's body is an attribute of it, read through the class, an
   * instance or `self` (Python `self.Kit()`, `club.Kit()`, `Club().Kit()`), inherited like a method and called to
   * construct it. The linker then takes such a call to the owner's (or its nearest base's) own nested class and
   * never to a namesake another class nests; a bare `Kit` means it only in the owner's own body. A language that sets
   * this tells two nested classes of one name apart by their owners (`namedTwin`), and states in `ClassInfo.boundMembers`
   * what else a class body binds to such a name. `ownHeads` are the words a method reaches its own object and class by
   * (`self`, `cls`): a member typed `self.Kit` is made from the class its own object holds.
   */
  nestedClassesAreMembers?: { ownHeads: readonly string[] };
  /**
   * The code of a `FunctionInfo.property` is always a getter (Python `@property`): a name holding what the property gave
   * runs that value, never the getter. Not set where it may be the value itself (a Swift stored closure).
   */
  propertyIsGetter?: boolean;
  /**
   * Every class a class inherits from is written on its declaration (Python `class Desk(ListMixin, GenericView)`), and
   * `self` is an instance of the class it is read in. A call on it that the class, its bases, its subclasses and what those
   * mix in do not answer is a member the project does not declare, never one of another class of the file; a class of which
   * that does not hold says so (`ClassInfo.openMembers`). Left off where
   * inheritance is also set up by statements the class facts do not hold (JavaScript prototypes, Lua tables), or a call on
   * the instance reaches a type standing beside it (a Rust `this`, a trait object: `memberBlocks` states what holds there).
   */
  basesStatedOnClass?: boolean;
  /**
   * A type gets its members from blocks written apart from its declaration (Rust `impl`), where `self` names the instance
   * and `selfType` the type. A call on either that the type, its interfaces and what its value forwards to
   * (`ClassInfo.openMembers`) do not answer is a member the project does not write out (`#[derive(Default)]`), never one of
   * another type of the file. Any other name is an ordinary variable there (`this`). Two files declaring one name declare two
   * types, neither with the other's members: a file's own is the one its signatures mean, and an interface member the caller's own
   * sub-project gives a type another one declares comes before the one it has there.
   */
  memberBlocks?: { self: string; selfType: string };
  /**
   * The language declares several functions or methods of one name in one scope, told apart by their parameter lists
   * (overloading). Core then spells the id of each overload with its parameter types as written
   * (`Squad.Pick(int,string)`, `core/owner-paths.ts`); a name declared once keeps its name. Left off where a second
   * declaration of a name is something else — a Python property's setter, an Elixir clause, a redefinition.
   */
  overloadedMembers?: boolean;
  /**
   * A call's argument labels are part of the name it calls (Swift: `move(by:)` is no call of `move(to:by:)`). The linker
   * matches a call's labels (`CallInfo.argLabels`, none written being `[]`) to a definition's parameters in order, a
   * trailing closure (`CallInfo.trailingClosure`) filling one past the last label; it checks a lone definition too, and a
   * call whose labels fit no definition the plugin states parameters for links to none of them. `"own"`: only the language's
   * own calls write them; another language calls the definition by the names it imports it under (Objective-C's
   * `sign:forClub:` is Swift's `sign(_:for:)`), so its labels decide nothing. Leaf data.
   */
  bindingLabels?: boolean | "own";
  /**
   * A named argument names a parameter of the method as the receiver's declared type states it, and reaches the method that
   * runs by its place (C#, Kotlin): an override may name its parameters otherwise. Left off where the name is bound at run
   * time, against the parameters of the method that runs (Python, PHP). Leaf data.
   */
  namedArgumentsByDeclaredType?: boolean;
  /**
   * Receiver words besides `this` and `self` that always name the current object or its type (Swift `Self`), never a
   * field, parameter or variable: a call on one whose argument count no overload of the class takes continues into the
   * supertypes (`pickOverloads`). Leaf data.
   */
  selfReceivers?: readonly string[];
  /**
   * The words before a method and before a field of the current object (C# `this.Find()`, `this._kits`; Python
   * `self.find()`), never one that skips a subclass's override (C# `base`). Where the action of a base class handles a
   * route of a subclass, what it calls on itself reaches what the subclass overrides or hands it (link strategy
   * `route-override`). Unset: a call without such a word alone (`Find()`, `_kits.All()`) is one on the object itself
   * there. Leaf data.
   */
  ownObjectWords?: { methods: readonly string[]; fields: readonly string[] };
  /**
   * An extension method (`ParamInfo.isReceiver`) links only from a file that has its declaring file in
   * scope by this language's import rules: the same file, a `using` of its namespace (or `using static`
   * of its class), its own or an enclosing namespace, a project-wide import, an imported project. Needs
   * `importsNamePackages`. Without it extension functions link from anywhere in the type space.
   */
  extensionsNeedImport?: boolean;
  /**
   * A member a project part adds to a library's type through an interface it implements (Rust `impl Badge for String`)
   * is the type's only where the caller has that interface in scope by name: its file declares it, an import names it
   * (`ImportInfo.specifiers`, or an alias of it), or a glob import (`ImportInfo.glob`) is of the file declaring it.
   * Elsewhere the call is the library type's own method of the name. Unset: a visible part's members always count.
   */
  libraryPartsNeedInterfaceInScope?: boolean;
  /**
   * A part (`ClassInfo.extension`) may add to a type of a library (Swift `extension CGSize`, an Objective-C category):
   * a part of a type no project file declares states nothing of that type, so a construction naming it links an
   * initializer the part adds, or nothing. The languages stating it extend each other's classes. Unset: a part belongs
   * to a project type, whose declaration the reading may miss.
   */
  partsExtendLibraryTypes?: boolean;
  /**
   * The command that runs these tests with the language's usual runner — by
   * test function where the runner can filter by name, else by file. Null
   * when it cannot say. Used by the impact report ("tests to run").
   */
  testCommand?(tests: readonly TestTarget[], ctx: TestCommandContext): string | null;
  /**
   * Calls that block the thread they run on — matched against a call's
   * `receiver.name` and its bare name. An async function calling one stalls
   * every caller (`readFileSync`, `time.sleep`, `requests.get`).
   */
  blockingCalls?: RegExp;
  /**
   * Calls that block only on a receiver of a given declared type (`task.Wait()` on a `Task`, not on a project class
   * that has a `Wait`). A call `name` of the form `receiver.member` inside an async function is flagged when `members`
   * matches the member and the receiver's declared type — a parameter, a local, a field of the caller's class, or the
   * declared return of the call it was initialized from — matches `receiverTypes`; an unknown type flags nothing, and
   * nor does a project class named like the type (`types`: its bare names, which the project must not declare).
   */
  blockingOnReceiver?: { receiverTypes: RegExp; members: RegExp; types: readonly string[]; readMembers?: RegExp };
  // `readMembers`: properties that block the same way when read (`task.Result`); the plugin states them as
  // `FunctionInfo.propertyReads`, receiver chains included (`repo.FindAsync().Result`, typed by the declared return).
  /**
   * How the language documents a function or class, so its first sentence
   * becomes `FunctionInfo.doc` / `ClassInfo.doc` (core/doc-comments.ts). On
   * the manifest because tools read it on demand, with no plugin body loaded.
   * Shared shapes live in `extractors/shared/doc-comment-specs.ts`.
   */
  docComments?: DocCommentSpec;
  /**
   * What joins a member to its receiver, where that is not `.` and `::`: C reaches one by `->` too, PHP by `->` and never by
   * the `.` that joins two texts, Lua calls a method with `:`. Elsewhere an arrow stands before what a lambda, a branch or a
   * signature gives, and the text before it is no receiver (`k -> k.goals(1)`).
   */
  memberJoints?: readonly string[];
  /**
   * How a file of this language is read in its sub-project, from the project's mix of files: `mix` counts the
   * project's discovered files by lowercase extension (`.c`, `.h`, …), the sub-project's own, nested projects
   * excluded. An extension several languages share (`.h`) has one owner, so its reading can depend on who else
   * is in the project. Returns a variant name the owner's `meta.antlr` reader receives as its second argument, or
   * nothing for the default reading. Pure and cheap: core calls it once per file before any worker starts, and the
   * variant joins the file's cache stamp, so a project whose mix flips re-reads the files it concerns.
   */
  readingVariant?(relativePath: string, mix: Readonly<Record<string, number>>): string | undefined;
  /**
   * Where a client router renders its pages, as it reads in a UI file's source (`<RouterView`,
   * `<Outlet`, Blazor's `@Body`). A UI file rendering it that no page uses is the app's shell:
   * what its components link to is offered around every page (core/screen-flow.ts).
   */
  routerOutlet?: RegExp;
  /**
   * The language's pages write links relative to the document's base `/` (Blazor's
   * `<base href="/">`): `href="cart"` and `NavigateTo("user/orders")` mean `/cart` and
   * `/user/orders`, `href=""` the home page.
   */
  linksFromBase?: true;
  /**
   * The label of this language's screens in `ScreenInfo.formType` (`SwiftUI` → `SwiftUIPage`), where
   * the web label a screen of no web file gets would be wrong.
   */
  screenFormLabel?: string;
  /**
   * The module of native/ (`file-reader`) that reads whole files of this language, from the text to the JSON of the
   * analysis, where `CLARIFYDOC_ENGINE` asks for Rust. Said once the module reads all that this plugin does: its patterns
   * or its grammar, its parser's reading, its taint walk. The module's own list has to name the language.
   * Where its `preprocess` refuses a file or hands it on, that is a `claim` there.
   */
  readInRust?: string;
  /** How files of this language are parsed. */
  parsing: "tree-sitter" | "regex" | "custom";
  /**
   * File extensions (with leading dot) owned by this language. An extension
   * has ONE owner — the registry throws on a second claim. A plugin whose
   * extension also names foreign formats (openapi's `.json`, a `.d` make
   * dependency file) refuses those files in `preprocess` with `{ skip }`.
   */
  extensions: readonly string[];
  /**
   * The endings (with leading dot) of this language's files that are one component each, those of a container read as this
   * language included (a `.vue` or `.svelte` page is JavaScript or TypeScript, as its script says). A page routed by its place
   * in the tree and naming no other component is then its own (link strategy `route-self`), and an ending left out gets no
   * such link (the `.astro` of TypeScript). Unset: the file of a route is no component, and the route is linked by the
   * name of its handler alone.
   */
  componentExtensions?: readonly string[];
  /**
   * Path suffixes of files ANOTHER plugin owns by extension (`.cls`, `.object-meta.xml`) that this plugin may read:
   * the registry offers each such file to this plugin's `adopt` before the owner's `preprocess`. A file it takes is
   * read as this plugin's language; the owner keeps the extension. A suffix has one adopter.
   */
  adoptsSuffixes?: readonly string[];
  /**
   * Fragment files this language reads only where a file of its own family includes them (C `#include "table.def"`):
   * a `.def` X-macro table, an `.inc` body spliced into a function. An extension another plugin owns (`.inc`) stays
   * that plugin's unless an includer names the file; one nobody owns (`.def`, which is as often a Windows module
   * definition) is read only when one does. Discovery reads the includers of the family once, and only when such a
   * file exists. `includes` returns every path the text writes in an include of that extension (written, not
   * resolved: discovery matches it to a file); `dataOnly` lists the extensions whose files are tables of macro
   * calls, never code (their calls are no function calls). `ownFilesOnly`: only a file of this very language spells an
   * include this way, not its whole family. `resolve` finds the file an include means where the language looks it up by
   * rules of its own (any letter case); absent, core takes the file beside the includer, then the one path ending so.
   * An extension may have several readers: a file is read by the language whose include named it first.
   */
  includedFragments?: {
    extensions: readonly string[];
    includes(text: string, extension: string): readonly string[];
    resolve?(importingFile: string, written: string, files: ReadonlySet<string>): string | null;
    ownFilesOnly?: true;
    dataOnly?: readonly string[];
  };
  /**
   * Language family: languages whose files resolve each other's bare-name
   * imports (`jvm` = Java/Kotlin/Scala, `dotnet` = C#/VB/XAML/Razor, `cfam` =
   * C/C++/Objective-C, `script` = JS/TS/Vue/Svelte). Bare-name resolution only
   * trusts candidates in the importer's own family — Pascal `uses X` never
   * imports a .js file. Unset: no family, so candidates are not filtered.
   */
  family?: string;
  /**
   * Whether import resolution should treat files of this language as
   * resolvable targets (extension stripped when building path maps).
   * False for resource formats like Delphi .dfm that share basenames with
   * their code counterpart and are never imported by name. Default: true.
   */
  importTarget?: boolean;
  /** Tree-sitter grammar location(s) for `parsing: "tree-sitter"` languages. */
  grammar?: GrammarSpec;
  /**
   * One type's declaration can be split across files of a directory — C#/VB
   * partial classes, Swift/Dart extensions, Obj-C categories, C++
   * out-of-line member definitions, Rust `impl` blocks, Go methods beside
   * their struct, reopened Ruby classes. The linker then treats same-named
   * classes of one directory as ONE type (shared members, methods found in
   * sibling files, counted once). Elsewhere (Python, JS/TS, Java, PHP, …)
   * two such classes are different types and stay apart.
   */
  typesSpanFiles?: boolean;
  /**
   * A type and its companion are two same-named declarations of one file under one owner (Scala `class RClub` and
   * `object RClub`): a field lookup reads the members of every one of them, so `RClub.T` finds the object's `val T`
   * and `club.id` the class's `id`, whichever the file's name map holds. Omitted where a same-named pair is two types.
   */
  companionPairs?: boolean;
  /**
   * The language declares a property's read and write accessors as twins under one name (VB6 `Property Get` /
   * `Property Let`) and marks `FunctionInfo.accessor` on them and `CallInfo.written` on an assignment's target: a call
   * links to the accessor it runs (`accessorTwinLine`). Omitted where twin accessors are not told apart by the call.
   */
  accessorTwinsByAccess?: boolean;
  /**
   * A type the directory does not declare is looked up beyond it, like any other language's (own file, sub-project,
   * the project's only one) — Ruby's classes and Rust's structs live in other directories of one project. With
   * `typesSpanFiles`, the same-directory declarations still lead (a reopened class, a struct and its `impl` blocks).
   */
  typesBeyondDirectory?: boolean;
  /**
   * With `typesSpanFiles`: a type's parts are the files of ITS directory only (Go: a package IS its directory), so a
   * same-named type another directory declares is another type, never a part of this one whatever its project. Omitted
   * where a part may sit anywhere (C# `partial`, a Rust `impl Trait for T` in the crate that defines the trait).
   */
  typePartsInDirectory?: boolean;
  /**
   * Whether a member of this name belongs to the directory that declares it: a type of another directory cannot name it,
   * and may declare the same name as another member (Go: a lower-case name is its package's own). Omitted where a member's
   * name says nothing about who sees it.
   */
  directoryMemberName?: (name: string) => boolean;
  /**
   * A type name a fact states is the type's whole name (an Elixir module, `File.Error`): core's member-effects lookup
   * matches it whole, never by its last segment.
   */
  wholeTypeNames?: boolean;
  /**
   * Leading path segments of a written type that name no module of their own (Rust `crate`, `self`, `super`): core's
   * member-effects lookup drops them before asking whether the project backs the qualifier of a qualified name
   * (`crate::Club` is the project's own `Club`, `std::io::Error` no project class).
   */
  relativeTypeQualifiers?: readonly string[];
  /**
   * The analysis records every way a file can name one of its types — an import by name, an annotation, a base
   * class, a construction — so a class with no `blastRadius[].typeUsages` record is named by nobody (impact then
   * narrows by member; where this is unset, a class without a record keeps every importer charged).
   */
  typeUsageComplete?: boolean;
  /**
   * The plugin states `FileAnalysis.moduleNames` (its `ast.moduleNames` hook), so a line above a definition that no
   * module-level name owns is no constant. Static, so impact can ask it before any plugin is loaded; held equal to
   * the hook by a test.
   */
  statesModuleNames?: boolean;
  /**
   * The plugin states every HTTP server its files start (`FileAnalysis.serverListens`, its `ast.serverListens` hook),
   * so a project whose route files are all in such languages, and whose servers all listen on literal ports, serves
   * its routes on those ports only: call origins send a loopback request to any other port, that no address, mapping
   * or proxy bridges, to another service. Held equal to the hook by a test.
   */
  statesServerListens?: boolean;
  /**
   * A type named by a path call (`Garage::park()`, `Garage::new()`) is in scope only where the language says
   * so: through an import (`use`, a glob, a re-export), the module path written before it
   * (`crate::garage::Garage::park()`), or its own file. The linker then never binds such a call to a
   * namesake or lone declaration elsewhere in the project that nothing in the file reaches — it
   * leaves the call unlinked, and a link it does make is the class-name one. `separator` splits a written
   * path (`CallInfo.receiverType`, `crate::garage::Garage`); `selfTypes` are the names that mean the caller's own type.
   * `typeSegment` says which segments before the last name a TYPE rather than a module (`Shape` in
   * `Shape::Kind::make()`): the path is then an associated item of that type, which no import or module path
   * binds, so the call stays unlinked. `parentModule` is the segment that means the module above (`super`), `ownModule` the one
   * that means the module the path is written in (`self`).
   */
  pathCallTypesNeedScope?: { separator: string; selfTypes: string[]; typeSegment?: RegExp; parentModule?: string; ownModule?: string };
  /**
   * How a structurally satisfied interface (`ClassInfo.structural`) is checked
   * beyond a method's name and parameter count — a language that demands
   * identical signatures (Go). Absent: name and arity only (Python `Protocol`).
   */
  structuralMatch?: StructuralMatch;
  /**
   * A render call's template name as the paths its template file may end with,
   * for a framework that spells names its own way: Laravel `view('clubs.show')`
   * → `views/clubs/show.blade.php`, CodeIgniter `view('clubs/edit')` →
   * `views/clubs/edit.php`, Phoenix `render(conn, :show)` in `ClubController`
   * → `controllers/club_html/show.html.heex`. `fromFile` is the file of the
   * handler that renders. The file they name is a template even in this
   * language. None leaves the name to the generic path-suffix match.
   */
  templatePaths?(name: string, fromFile?: string): string[];
  /**
   * Identifiers are case-insensitive (VB, Pascal/Delphi): `_repo.save()`
   * calls the `Save` that `_Repo`'s class declares. The linker then matches
   * member, local, parameter and method names without regard to case.
   */
  caseInsensitiveNames?: boolean;
  /**
   * Function and method names are case-insensitive while variables and
   * properties are not (PHP): `$this->writeUTF()` calls the `writeUtf` the
   * class declares, but `$Repo` is not `$repo`. The linker folds case only
   * when it looks a callable up, after an exact match fails.
   */
  caseInsensitiveCallables?: boolean;
  /**
   * Namespaces the language's own library owns (`["std"]`): a name written through one (`std::vector`, `std::fs::File`)
   * is never a project's, whatever namespace the caller sits in.
   */
  libraryNamespaces?: readonly string[];
  /**
   * A design file (Delphi `.dfm`/`.lfm`/`.fmx`): its root object names the
   * class its code unit declares (`object frmPlayers: TfrmPlayers`) and
   * describes that form's components. The linker never takes such a class as
   * a type definition of its own — the code declaration is the type, and a
   * second "definition" would make every `form: TfrmPlayers` ambiguous.
   */
  designFormat?: boolean;
  /**
   * The language declares data shapes — tables, models, entities — and its
   * classes are those shapes, never a type code constructs or calls into (SQL
   * tables, Prisma models, a Core Data model). The symbol linker keeps such
   * classes out of every type catalog a call resolves through, as it does an
   * `apiContract` language's schemas: `laps(3)` in Rust is no call into the
   * `laps` table. Its functions (a stored procedure, a named query) stay
   * targets.
   */
  schemaFormat?: boolean;
  /**
   * Class-level calls that construct an instance (Delphi `TFoo.Create(…)`,
   * Ruby/Crystal `Foo.new`): a `X.<name>` call on a class that declares no
   * method of that name reaches the class's constructor, of several the one taking its arguments, else the class.
   */
  constructorCalls?: readonly string[];
  /** A class's bare name called (Delphi `TFoo(Item)`) converts a value to it: the call reaches the class and constructs none. */
  classCallConverts?: boolean;
  /**
   * Method names that are a class's constructor here beyond the shared ones
   * (`constructor`, `__init__`, `__construct`, `New`, `new` and the class's own
   * name): Swift `init`. A call constructing the class reaches the one the
   * class itself declares.
   */
  constructorNames?: readonly string[];
  /**
   * A `self.<constructor>(…)` call inside an initializer hands the construction to another initializer of the type
   * (Swift `self.init(…)`), where elsewhere it re-runs a method like any call (Lua `self:init()`): the linker never
   * links such a call to the initializer that writes it unless the labels it writes are exactly that initializer's own.
   * Any other call tied between overloads, one of them the function that writes it, rests on another of them: an
   * overload forwards to a sibling far more often than it recurses. The tie stands, and a call one overload takes keeps it.
   */
  overloadsDelegate?: boolean;
  /**
   * Generic types an `await` unwraps to their first type argument — what a
   * local initialized by `await repo.FindAsync(id)` holds when `FindAsync`
   * declares `Task<User>` (C# `Task`/`ValueTask`, TS `Promise`, Dart
   * `Future`). Unset where an async function declares the awaited type
   * itself (Python, Kotlin `suspend`). Rust lists its `Result`/`Option` here:
   * `?` and `.unwrap()` unwrap them the way an `await` unwraps a task. An
   * entry `*Result` matches by suffix (a project's `type FlowyResult<T>`).
   */
  asyncResultTypes?: readonly string[];
  /**
   * What a hop out of a declared type yields — one hook for wrappers, lists, maps and index reads. A wrapper hop
   * (Java `join`/`get`/`orElseThrow`/`block` on a declared `CompletableFuture<Club>`/`Optional<Club>`, Kotlin `await`
   * and `.value` on `Lazy<Club>`, C# `.Value` on `IOptions<ClubSettings>`) goes on from the wrapper's first type
   * argument; an element hop (`get` or `[i]` on a declared list, a map's VALUE) from the element. Core reads it only
   * where the segment before the hop DECLARES the type (never a project class's own `get()`), and refuses a wrapper
   * name the project declares as a class. Built by `valueOut` (`extractors/shared/value-out.ts`) from the plugin's tables.
   */
  valueOut?: ValueOutHook;
  /**
   * The element types of a declared tuple return type as the language writes it (`tuple[Club, Car]` →
   * `["Club", "Car"]`), `each` where every position holds one type (`tuple[Club, ...]`), or null for any other type.
   * Reads `FunctionInfo.returnType` for a local bound by tuple unpacking (`localTypes[].fromIndex`), and any type
   * written in parentheses for the types it references (`parseTypeRefs`).
   */
  tupleElementsOf?(returnType: string): string[] | { each: string } | null;
  /**
   * A structured binding over a class the project declares (`auto [club, rank] = standing()`, C++17) takes the
   * class's own data members in declaration order: with no `tupleElementsOf` reading, a local bound by position
   * (`localTypes[].fromIndex`) is the type of that field. Not for a class with a base (its members span classes).
   */
  bindsStructFields?: boolean;
  /**
   * The element a declared collection type states (`Club[]`, `list[Club]`, `List<Club>`, `[]*Club` → `Club`), or null
   * for any other type. Reads the declared type of a field or a call's result for a loop variable
   * (`localTypes[].element`); whether the element is a project class is the linker's call. `as` (an iterator local, `localTypes[].iterator`): the
   * element the iterator itself is (`iterated`) or the one its dereference reaches through a pointer (`dereferenced`); unset, a loop variable's.
   */
  collectionElementOf?(type: string, as?: "iterated" | "dereferenced" | "received"): string | null;
  /**
   * The parameters a function type states, as written (Rust `Box<dyn FnOnce(&Club, u32) -> bool>` → `["&Club", "u32"]`), or null for
   * any other type: what a function literal handed to a parameter of that type is run with (`CallInfo.receiverFrom.handed`).
   */
  functionTypeParameters?(type: string): string[] | null;
  /**
   * What a type made of other types is (Go `[]T`, `*T`, `chan T`, `map[K]T`), or null for any other type. `type` has no
   * spaces. A generic function's type parameter is bound by an argument where the type of the parameter and that of the
   * argument have the same wrapper: `xs []T` handed a `[]Club` binds `T` to `Club`. Unset: only a parameter whose type is the
   * type parameter alone (`T`) binds it.
   */
  composedTypeOf?(type: string): ComposedType | null;
  /**
   * An import puts the imported file's top-level functions in scope without
   * naming them — PowerShell dot-sourcing / `Import-Module`, Bash `source`:
   * a bare call no definition in its own file answers is linked to the ONE
   * imported file that defines it. Unset for module systems that bind names
   * explicitly (JS, Python, Java), where such a call names something else.
   */
  importsShareScope?: boolean;
  /**
   * The language's imports are textual includes (COBOL `COPY`): the included file's text IS part of the includer, so
   * its names are the includer's, and the includer's names are the included file's (a copybook's `PERFORM` reaches a
   * paragraph of the program that copies it). With `importsShareScope`, a bare call is looked up in the whole include
   * closure of its file (the file itself, what it includes, transitively) and linked only where one file defines the
   * name; a call the included file does not define is linked to each file that includes it and does define the name.
   * Unset on every other language, whose output stays as it was.
   */
  textualInclude?: boolean;
  /**
   * What joins the parts of a qualified entry target (`CallInfo.entryQualifiers`, then the call's own name): `"/"` names
   * map `PITCH` of mapset `SQUAD` as `SQUAD/PITCH`, the name the target language's plugin gives its function. Unset
   * on a language that states no qualifier.
   */
  entryQualifierJoin?: string;
  /**
   * Extensions of the files that DECLARE what a same-named file defines (C/C++
   * headers: `helpers.h` declares `int helper(int)`, `helpers.c` holds its
   * body). With `importsShareScope`, an include of such a file also brings in
   * the functions its same-stem files of the family define — never one they
   * keep to themselves (`isExported: false`, a C `static` function).
   */
  declarationExtensions?: readonly string[];
  /**
   * A class lists several bases that are all classes (Python `class D(B, C)`):
   * its `extends` and `implements` together, in order, are its bases, and a
   * member is looked up along the C3 method resolution order.
   */
  multipleInheritance?: boolean;
  /**
   * With `multipleInheritance`: the base list is linearised right-most first (Solidity `contract C is A, B` takes B's
   * member before A's), not left-first (Python, C++).
   */
  rightmostBaseFirst?: boolean;
  /**
   * How a call's argument count is judged against a definition of this
   * language (the patch check). Unset: every parameter without a default is
   * required and no more arguments than parameters are accepted.
   */
  callArity?: {
    /** Fewer arguments than parameters are accepted (JavaScript: the rest are `undefined`). */
    missingAllowed?: boolean;
    /** More arguments than parameters are accepted (PHP userland functions, JavaScript). */
    extraAllowed?: boolean;
    /**
     * Decorators known to keep the signature as written; a definition with any
     * other is not judged — a decorator may inject or rewrite parameters
     * (Python `@inject`, `@click.option`). Unset: decorators are never judged
     * to change the signature.
     */
    signatureKeepingDecorators?: readonly string[];
  };
  /**
   * Every file of a directory shares one top-level scope (Go: a package IS
   * its directory; Kotlin and Swift files of one package/module): a bare call
   * the caller's file does not define reaches the ONE other non-test file of
   * that directory declaring the function. Two declarations (build-tagged
   * `x_linux.go` / `x_windows.go`) decide nothing.
   */
  directoryScope?: boolean;
  /**
   * With `directoryScope`: the scope is the DECLARED package, not the folder (Kotlin) — the files of one `package`
   * in any directory of the sub-project share their top-level functions, and a class name written bare in one of
   * them is the class its own package declares before any namesake of another package.
   */
  packageScope?: boolean;
  /**
   * Fields are only reached through the instance — `this.x`, `self.x`,
   * `$this->x` — and the call extractor keeps that head (JS/TS, Python,
   * PHP): a bare `repo.find()` names a local, parameter or global, never a
   * field. Languages with implicit `this` (Java, C#, Kotlin, Swift, …) and
   * regex extractors that drop the head (`self.repo.find(` → `repo.find`)
   * leave it unset, so a bare name may still be a field.
   */
  explicitSelfMembers?: boolean;
  /**
   * A mixed-in module's method may call on itself what only the classes taking the module have, since the member is
   * looked up when the call runs (a Ruby module, a PHP trait): such a call links to the one definition those classes
   * agree on. Left unset where the compiler asks the module itself for every member (a Dart `mixin … on Base`).
   */
  mixinsCallIncluders?: boolean;
  /**
   * The bare names of stdlib noise (`CALL_NOISE`: `print`, `len`, `Some`) this language predeclares — a bare call of one
   * reaches no function of the project (Go's `delete(m, k)`, Rust's `Ok(x)`, Ruby's `puts`), so it is never held. Stating
   * the list, even an empty one, keeps every OTHER bare noise-named call (`format(…)`, `open(…)`, `select(…)`) as
   * `CallInfo.noiseNamed` until the project says whether a top-level function of the name exists in its sub-project
   * (`dropUnseenNoiseCalls`). Unset: such a call is dropped at extraction, except as the enclosing type's own method
   * where the front end states `bareSelf`.
   */
  predeclaredCalls?: readonly string[];
  /**
   * Every member call is named by its receiver from the head the source writes (`club.league.relegate`,
   * `items[0].league.relegate`, `this.club.x`), or says it is not (`CallInfo.receiverCut`): a name's first part is
   * then the receiver's own head, and a field of the caller's class or a module binding of that name types the
   * receiver for the name guesses' veto, as a local or a parameter does. Unset where a front end names a path by
   * its last names without saying so (the brace scans' `league.relegate` for `club.league.relegate(`).
   */
  callPathsFromHead?: boolean;
  /**
   * A type is never reached through a path of values: in `a.b.C.m(` the middle name is a field or a variable, whatever
   * class of that name the project declares (Go has no nested type paths; `pkg.Type.M(` is no call syntax). A call
   * whose name keeps only the last names of such a path (`CallInfo.receiverCut`, `s.Controller.Delete(` read as
   * `Controller.Delete`) is then never given to a namesake class by the name guess, and a member held back as noise
   * (`String`, `Close`) that is called through such a path from a typed head (`c.Status.String(`) is restored. Unset where a dotted path may
   * name a type (a namespace, a package: Java, Elixir, C#).
   */
  valuePathsNameNoType?: boolean;
  /**
   * Inside a method, a bare call names the enclosing class's member (or a base's) before a free function
   * of the same name in the file, whatever the parameters: the implicit receiver's scope comes first
   * (Kotlin, C++). The free function stays outside the class body, where the call states its scope
   * (`CallInfo.globalScope`, `namespaceQualified`), where the calling body imports the name, where the
   * class only befriends it (`FunctionInfo.friend`), and where only a base in `ClassInfo.dependentBases` has the
   * member. Unset where a bare name in a method is the free function (Rust,
   * whose methods need `self.`) or where this has not been measured.
   */
  bareMembersHideFunctions?: boolean;
  /**
   * A method named like its class or a base of it is a constructor, never a member a bare call names: `Lorry(3)` beside
   * `Lorry::Lorry(int)` constructs, and a member initializer list may read as methods named like the bases it initializes
   * (C++). Unset where such a method is an ordinary member (Kotlin `fun Lorry(gear: Int)` in a class `Lorry`).
   */
  constructorsBearClassName?: boolean;
  /**
   * An interface hands its class-level members (`FunctionInfo.classLevel`) to the types that conform to it: a bare call in a
   * class-level member of one reaches them (Swift, a `static func` of a protocol extension). Unset where they stay the
   * interface's own (a Java interface's statics, a Kotlin companion's).
   */
  interfacesGiveClassMembers?: boolean;
  /**
   * A bare call's name is looked up lexically, in the one namespace that
   * holds variables, functions and classes alike (Python): a parameter of the
   * caller (`def build(Club): return Club()`) is what it calls — never the
   * module's or an import's `Club` — and a class declared inside a function
   * is that function's, reached only from within it (`def build(): class
   * Inner: …; return Inner()`), shadowing a module class or an import of its
   * name. Unset where a method and a parameter of one name never collide (Java)
   * or a class declared in a function is global (PHP).
   */
  lexicalCallScope?: boolean;
  /**
   * A function the framework runs and hands to a parameter of its name (a pytest fixture):
   * where a parameter shadows its namesakes (`lexicalCallScope`), a call of that parameter
   * (`def test_x(start_match): start_match(1)`) still reaches it. `defFile` declares the
   * function, `callerFile` holds the parameter. Leaf code.
   */
  parameterInjector?(fn: { name: string; decorators: string[] }, defFile: string, callerFile: string): boolean;
  /**
   * The call extractor reads some member calls without their receiver (C++
   * `coach->drill()` is `drill`), so a bare call the caller's class and its
   * bases do not answer — or any call from a free function — may still be
   * another class's method: a same-file one is kept, as a guess (INFERRED),
   * unless the parse read the whole file and either no such member takes the
   * call's argument count, or the caller and every base of its class are known.
   * Unset, such a call never reaches another class's member — `load()` in
   * Java is the caller's own, or an enclosing class's.
   */
  bareCallsHideReceivers?: boolean;
  /**
   * A member of the caller's own class, written without `this.`, is the head of a qualified call before a
   * type of that name is (C# "Color Color": a property `Shade Color` makes `Color.Darken()` a call on the
   * property, never on a class `Color` the project also declares); so is a parameter or local of the caller's
   * callable, whatever its type (`var Audio = Make(); Audio.Click()`). A member whose declared type is the
   * head itself leaves the call to the type, as the language's rule does.
   */
  bareMemberReceivers?: boolean;
  /**
   * A class declared inside another class or module does not share its
   * methods (Ruby: `class Scope` inside `class Policy` reaches none of
   * Policy's instance methods): a bare call in it never reaches the enclosing
   * class's member. Unset, an enclosing class's member is in reach, as from a
   * Java inner class.
   */
  nestedClassesShareNothing?: boolean;
  /**
   * A module's top-level names reach another file only through an import
   * naming them (JS/TS, Python): in a module, a class name the file neither
   * declares nor imports is a global (`Map`, `Response`), never another
   * module's class of that name. A file with no import and no export is a
   * script, whose declarations are global, and is exempt on either side, as
   * is any file a wildcard or namespace import could reach. `autoImport`
   * names the files whose presence in a sub-project makes its exports global
   * without any import (a Nuxt config, unplugin-auto-import's declarations):
   * there the rule is off.
   */
  importsBindNames?: { autoImport?: RegExp };
  /**
   * Every function in a file sees its module-scope bindings (`const api =
   * useUserApi()` at the top of a JS module or a Vue `<script setup>`): a name
   * a function's own scope does not bind is looked up among the `<setup>`
   * locals. Unset where a function cannot see them (a Ruby `def`).
   */
  moduleLocalsInScope?: boolean;
  /**
   * A parameter or local declared as a union or an intersection of classes (`Club | Player`, `Club & Named`) may
   * be any of them: the linker links the call to each candidate that declares the member (AMBIGUOUS when several
   * do), and to none when a candidate names no project class. Set only where the type system states such types.
   */
  candidateTypeUnions?: boolean;
  /**
   * A file's exported module-level bindings (`FileAnalysis.moduleBindings`) are seen by the files that import it,
   * and by those it imports in turn (Ruby: a `require`d file's top-level constants are global once loaded). The
   * linker follows imports a few files deep; the files named must agree on the binding's type.
   */
  moduleBindingsFollowImports?: boolean;
  /**
   * The files of a directory are one package whose top-level names are shared (Go): a module-level binding
   * (`FileAnalysis.moduleBindings`) is seen by every other file of its directory, and so is a bare call's function
   * that a sibling declares (followed for its declared result). A binding two files type differently decides
   * nothing; a test file's is never seen by production code; a name a function binds itself
   * (`FunctionInfo.boundNames`) is never read through it.
   */
  directoryNamesShared?: boolean;
  /**
   * Language-specific filename/path patterns that mark a file as a test
   * (unit, integration, or e2e) — e.g. Go `_test.go`, JS `*_spec.js`/`*.cy.ts`,
   * Python `test_*.py`. Matched against the project-relative path (both `/` and
   * `\` separators). Cross-language conventions (`__tests__/`, `*.test.*`,
   * `tests/`, `cypress/`) are handled generically in `core/test-file-detector`,
   * so a plugin only declares what's idiomatic to its language. Test files are
   * excluded from route extraction (see `extractRoutes` callers).
   */
  testFilePatterns?: readonly RegExp[];
  /**
   * Where the folders of the repository end and the names the language or its router gives begin:
   * each pattern matches the path up to and including the root below which a directory is a
   * package segment (Java's `src/main/java/`: `com/example/demo/` is the package
   * `com.example.demo`) or a URL segment (a file-system router's `pages/`: `pages/test/index.tsx`
   * is the page `/test`). Core matches the folder-role words (test, spec, fixture, example,
   * sample, demo, bench) only against the part before the root's end; the earliest end wins.
   * A pattern that holds for some files only (Next's `app/`, for its router files) states that
   * in a lookahead. File name conventions (`*.test.tsx`, `FooTest.java`) and `__tests__/` are
   * not folder roles and read the whole path.
   */
  folderRoleRoots?: readonly RegExp[];
  /**
   * How a test file's name says which file it tests: the affixes the language's runners put on the
   * subject's stem — Go `_test` (`club_test.go` → `club`), Python `test_` / `_test`, JUnit `Test` /
   * `Tests` / `IT`, RSpec `_spec`. Stripped once each, longest first, from the stem (the name
   * without its extension); the cross-language `.test` / `.spec` are stripped by core.
   */
  testSubjectAffixes?: { prefixes?: readonly string[]; suffixes?: readonly string[] };
  /**
   * Language-idiomatic GENERATED-file conventions: `*.Designer.cs`, `*.g.cs`,
   * `*.pb.go`, `*_pb2.py`, `*.freezed.dart`. Matched against the
   * project-relative path.
   *
   * Generated-code detection is otherwise directory-based (barrel trees,
   * `generated/`, `vendor/`) plus whatever a team writes into its config, so a
   * codegen convention that names FILES rather than folders was invisible and
   * its output counted against the team's quality signals.
   *
   * A match does NOT stop the file being analyzed — its screens, routes and
   * entities are real facts, and a WinForms `*.Designer.cs` is the only place a
   * form's layout exists. It excludes the file from the quality signals
   * (patterns, duplicates, layer violations, refactor pressure, the health
   * grade), which is what a team neither writes nor maintains should be
   * excluded from.
   */
  generatedFilePatterns?: readonly RegExp[];
  /**
   * Single-file libraries of this language copied into a source tree, known by
   * the banner a release writes at the top of the file (first 4 KiB): the
   * SQLite amalgamation, nlohmann's `json.hpp`, `stb_*.h`. A match marks the
   * file vendored (`FileAnalysis.vendoredLibrary`) wherever it sits: its
   * functions stay analyzed, but its routes, screens, calls and data are not
   * the project's, and it leaves the quality signals.
   */
  vendoredBanners?: ReadonlyArray<{ library: string; banner: RegExp }>;
  /**
   * Builtin member/method names (`set.add`, `str.toUpperCase`) — a call whose
   * leaf is one of these never resolves to a project symbol by name-uniqueness
   * heuristics (a project method merely sharing the name is a coincidence).
   */
  builtinMembers?: readonly string[];
  /**
   * Framework member names (ActiveRecord's `find_by`, `save`, `where`) that a plain receiver the
   * project cannot type never resolves to a project definition of by name-uniqueness: the call is
   * the framework's far more often than the one class that happens to define the name. Kept apart
   * from `builtinMembers`, which is read across every language. A stated receiver, a typed one
   * and a class's own definitions are unaffected.
   */
  untypedReceiverMembers?: readonly string[];
  /**
   * Methods through which a class hands member access on to another type (C++ `operator->`): a receiver declared with a
   * class that declares one may reach members its own class does not have, so its declared type contradicts no unique
   * project member of the called name.
   */
  memberForwarders?: readonly string[];
  /**
   * A lowercase receiver the linker cannot type (`whistle.blow(…)`) links by the one project definition of the member's
   * name only when the file shows the definition's class: declares it, imports it, or names it as a type. Without that
   * the call is as likely the library's as the project's.
   */
  untypedReceiverNeedsClassInSight?: boolean;
  /**
   * stdlib / well-known package prefixes: an import source equal to a prefix,
   * or starting with `<prefix>.` or `<prefix>/`, never resolves to a project file.
   */
  externalModulePrefixes?: readonly string[];
  /**
   * Whether an import of this language's file names its standard library
   * rather than a project module (Python `import types` beside a project's
   * `league/types.py`). Unlike `externalModulePrefixes`, which every language
   * shares, it is asked only for this language's files, and it may look at the
   * project's files (`hasFile`, posix paths from the analysis root) to tell a
   * project module that shadows the library from one that does not. Such an
   * import never resolves to a project file, and a name it binds is never a
   * project namesake. Leaf code.
   */
  standardImport?(importingFile: string, source: string, hasFile: (path: string) => boolean): boolean;
  /**
   * The project file an import of this language names, read from the project's
   * files alone (`hasFile`, posix paths from the analysis root) — what core's
   * generic `resolveImportSource` asks before its path rules, for the callers
   * that hold no `ImportResolveContext` (the entity graph, the screen builder).
   * `undefined` leaves the import to the generic rules; `null` says it names no
   * project file. Asked for a non-relative import first thing, and for a
   * relative one before the generic extension list. Leaf code.
   */
  resolveImportByFiles?(importingFile: string, source: string, specifier: string | undefined, hasFile: (path: string) => boolean): string | null | undefined;
  /**
   * Namespace roots (first path segment) that mark an import as external for
   * directory-import resolution (e.g. "System", "java", "com").
   */
  externalNamespaceRoots?: readonly string[];
  /** import source (exact, or prefix-matched with "/" or ".") → framework id. */
  frameworkImportHints?: Readonly<Record<string, string>>;
  /**
   * Manifest-level framework rules for this plugin's ecosystem, evaluated per
   * project root by `core/framework-detector`. Family plugins (javascript,
   * java-kotlin, pascal) attach rules to ONE member manifest only, so the
   * registry aggregates each rule exactly once.
   */
  frameworkRules?: readonly FrameworkRule[];
  /**
   * Well-known relative paths whose existence at a project root identifies a
   * vendored framework that no manifest records (e.g. CodeIgniter 2/3's
   * `system/` tree). Collected into `ProjectInfo.markerFiles` with a cheap
   * existsSync per candidate; rules then match on membership.
   */
  markerCandidates?: readonly string[];
  /**
   * Root-level build-manifest filenames whose presence at the project root or
   * a sub-project root activates (lazy-loads) this plugin even when no source
   * file of the language was discovered — e.g. `go.mod` activates go so its
   * `knownPackages` can classify the dependency inventory.
   */
  activationFiles?: readonly string[];
  /**
   * Files that mark a directory as a sub-project root (`package.json`, `*.csproj`, `Cargo.toml`) — the
   * project detector's marker table, built by the registry. Static manifest data, like `activationFiles`.
   */
  projectMarkers?: readonly ProjectMarkerSpec[];
  /**
   * Folder names that bundle libraries one subfolder each in this language's trees (`deps` for the sources a C build
   * vendors or an Erlang/Elixir build fetches). The name alone says too little (another ecosystem's `deps/` holds its
   * own modules), so the folder counts as vendored only where code sits in two or more of its subfolders.
   * Compared case-insensitively; the registry unions every plugin's names (`LIBRARY_FOLDERS`).
   */
  libraryFolders?: readonly string[];
  /**
   * Package managers this plugin owns — manifest parsers and import matching
   * (see `PackageManagerSpec`). Family plugins attach them to ONE member.
   */
  packageManagers?: readonly PackageManagerSpec[];
  /**
   * How a project of this language is built, tested and started, read off the files at its root
   * (package.json scripts, go.mod, Cargo.toml, pom.xml, a `.csproj`, …) — what an agent orients by
   * (`ProjectAnalysis.projectCommands`, `clarifydoc_status`). Static manifest data, like `packageManagers`.
   */
  projectCommands?: ProjectCommandSpec["commands"];
  /**
   * The files of a project that its test framework runs while setting a test run up — before any
   * test calls them (a migration applied to the test database, an application's start-up hook) —
   * read off the root's test configuration and the project's analyses: what `fileTestVerdict` counts
   * tested without a call (`ProjectAnalysis.testSetupRuns`). Empty when the configuration turns that
   * setup off or does not say the framework runs it. Leaf code: reads only its arguments.
   */
  testSetupRuns?(root: ProjectRootView, files: readonly FileAnalysis[]): Array<{ file: string; reason: string }>;
  /**
   * Folders of a project that its manifest says hold test code the path alone does not (a harness crate: an unpublished
   * `tests-league` package): `root` reads the project's root, `rootPath` is that root from the analysis root (`""` for
   * the analysis root). Returns folders relative to `root`, `""` for the whole project. Core treats every file below
   * one as a test file (`isTestFile`); it names no convention. Leaf code: reads only its arguments.
   */
  testDirectories?(root: ProjectRootView, rootPath: string): string[];
  /**
   * The bridges a code generator configured at a project root writes from another language's modules to this
   * language's functions (a `flutter_rust_bridge.yaml`, a `wasm-pack build` script): `root` and every path are
   * posix from the analysis root, `read` reads a file by such a path, `files` are the analyzed files. Core
   * joins a call through an import of a generated module to the function it binds (`foreign-bindings.ts`).
   * Leaf code: reads only its arguments.
   */
  foreignBindings?(root: string, read: (path: string) => string | undefined, files: ReadonlySet<string>): import("./analysis.js").ForeignBindingRule[];
  /**
   * Ecosystems this language's imports are matched against — usually one;
   * Swift/Objective-C import from SwiftPM AND CocoaPods packages.
   */
  packageEcosystems?: readonly PackageEcosystem[];
  /**
   * The package names an import source may be listed under in this language's registry, most specific first —
   * for a language whose import names differ from its distribution names (`cloudvendor.storage.blob` is the
   * distribution `cloudvendor-storage-blob`). Core tries each against the known-package tables of the importing
   * language's ecosystems. Leaf code: reads only its argument.
   */
  importPackageNames?(source: string): readonly string[];
  /**
   * How this language's programs are told where other services are: the
   * configuration files they read, the expressions that read them, and how an
   * environment variable addresses a configuration key. Core's call-origin
   * pass reads only this; it names no language, file or framework.
   */
  serviceConfig?: ServiceConfigSpec;
  /**
   * SOURCE files this language owns by basename — Play's `conf/routes`, shell
   * `.bashrc`. Discovery globs by extension, so without this such a file is
   * never analysed; the registry maps the basename to the language and
   * `getLanguageForFile` checks it before the extension. A leading-dot name is
   * path-scoped (a recursive glob for that basename beats glob `dot: false`);
   * it does not admit every hidden file.
   */
  namedFiles?: readonly string[];
  /**
   * Extensions claimed only under matching path folders — not entered in
   * `EXTENSION_TO_LANGUAGE`. Discovery globs every file of the extension below each
   * `under` directory name (a path segment), and `getLanguageForFile` returns
   * this language only when the project-relative path has that segment.
   * TypeScript's Markdown pages: `{ extensions: [".md", ".mdx"], under: ["pages"] }`
   * so `src/pages/club.md` is a page and a root `README.md` is not.
   */
  pathScopedExtensions?: ReadonlyArray<{
    extensions: readonly string[];
    under: readonly string[];
    /**
     * Discovery admits such a file only when the nearest `package.json` above it
     * matches (a docs folder's `pages/notes.md` in a project without the framework
     * stays unread). Absent: admitted wherever the path matches.
     */
    packageJsonMatches?: RegExp;
  }>;
  /**
   * Directories discovery skips as build output that this ecosystem keeps
   * SOURCE in, and the marker that says so — `bin/` is .NET's build output
   * everywhere else: `{ dir: "bin", marker: "bin/dune" }` (dune keeps
   * executables there), `{ dir: "bin", marker: "META6.json" }` (a Raku
   * distribution's scripts). The marker path is relative to the directory's
   * parent; the directory is read with the default ignores below it.
   * `markerMatches` narrows it to markers whose text matches (`package.json`
   * declaring `"bin"`). `requiresAnyOf` (paths beside the marker) additionally needs
   * one of them to exist: a Gemfile kept only for tooling, with no `app/` or `lib/`, is no gem. `directOnly`
   * reads only the files directly in the directory, not what sits below (scripts, not a build tree).
   */
  sourceDirs?: ReadonlyArray<{ dir: string; marker: string; markerMatches?: RegExp; requiresAnyOf?: readonly string[]; directOnly?: true }>;
  /**
   * The interpreter name (the program a `#!` line runs — `ruby` in
   * `#!/usr/bin/env ruby`, after `env` and its flags) of this language's
   * extension-less scripts: `/^ruby\d*$/`. Discovery then admits such a
   * script in a `bin/`, `script/` or `scripts/` directory (and the project
   * root) as a file of this language. Two languages must not claim one name
   * (`claimShebangInterpreters` refuses a second claim, as `claimTable` does
   * for extensions and basenames).
   */
  shebangInterpreter?: RegExp;
  /**
   * The interpreter names `shebangInterpreter` claims, written out (`["bash", "sh", "dash"]`),
   * each of which the pattern must match. The registry refuses a name two languages claim.
   */
  shebangInterpreterNames?: readonly string[];
  /**
   * Directory names, besides the root, `bin`, `script` and `scripts`, in which discovery also reads an
   * extension-less script by its `#!` line (`libexec`, where a command-per-file tool keeps the programs its
   * `bin/` dispatches to). The language is still the interpreter's, whichever plugin names the folder.
   */
  shebangScriptDirs?: readonly string[];
  /**
   * The language runs only in a client (a browser), so none of its files serves an HTTP endpoint: a contract
   * row's join by operation name never picks one of its functions as the handler (an Elm `getPlayer` is a request).
   */
  clientOnly?: boolean;
  /**
   * Files a default ignore skips that are this ecosystem's SOURCE where a
   * marker says so: below each `marker` file whose text `markerIs` accepts,
   * the files matching `pattern` — which must be the very default ignore the
   * rule lifts — are read too. TypeScript's hand-written types package:
   * `{ marker: "package.json", pattern: "**\/*.d.{ts,cts,mts}", markerIs: <a types-only manifest> }`.
   */
  readmitFiles?: ReadonlyArray<{ marker: string; pattern: string; markerIs(text: string): boolean }>;
  /**
   * Source roots below which every directory is a package, whatever it is
   * called: a relative posix path ending in `/` matches when it lies at or
   * below one. Java's `src/<set>/java/`: `…/com/example/league/vendor/` is the
   * package `com.example.league.vendor`, not a vendored tree, so the build-output
   * names discovery skips (`target`, `out`, `bin`, `obj`, `dist`, `vendor`) are
   * read there. A root inside a skipped tree is never reached.
   */
  packageRoots?: readonly RegExp[];
  /**
   * Source roots the build compiles without the tests (Java's `src/main/`): a file below one never means a class of a
   * test file by sharing its package. A file elsewhere may, a benchmark's source set (`src/jmh/`) being built on the
   * tests. Omitted where the layout says nothing about it.
   */
  mainSourceRoots?: readonly RegExp[];
  /**
   * Every file of a sub-project sees every type of it and no import says so, while the files state no package either
   * (VB: a project is one assembly): a production file may mean the class a `Tests/` folder of its own sub-project
   * declares. Omitted where a file names what it uses, or states its package.
   */
  typesShareProject?: boolean;
  /**
   * A file named with this prefix is also importable without it — Sass's
   * partials: `@use "buttons"` loads `_buttons.scss` (and `@use "theme"`
   * a `theme/_index.scss`). Import resolution tries the prefixed name.
   */
  partialPrefix?: string;
  /**
   * The file stems that make a file the index module of its directory: a directory imported by name is that
   * file (Python `pkg/__init__.py`, Rust `pkg/mod.rs`, JS `pkg/index.ts`). A binding named like the directory
   * then names the module itself.
   */
  directoryIndexStems?: readonly string[];
  /**
   * With `directoryIndexStems`: a module of a package is an attribute of it, so a call through an imported package
   * (`from league import cup` … `cup.draw.pick()`) walks the modules inside it, as long as the package's index file
   * binds the name to nothing else.
   */
  submodulesAreMembers?: boolean;
  /**
   * An import the file writes relative to itself is also searched on load
   * paths the build configures (Sass `includePaths` / `loadPaths`): when it
   * names nothing beside the importer, the one file of the family whose path
   * ends that way is meant. Off, a relative import names exactly one place.
   */
  importLoadPaths?: boolean;
  /**
   * Infixes a bundler picks between per target platform: React Native loads
   * `Button.ios.tsx` or `Button.android.tsx` for `./Button`. A file so named
   * also answers to the plain name when no plain file exists (the first
   * suffix listed wins), and dead-code resolution keeps every variant alive.
   */
  platformSuffixes?: readonly string[];
  /**
   * OTHER languages this plugin's `dispatchResolvers` act on (beyond its own).
   * Discovering any of them lazy-loads this plugin too, so a cross-language
   * resolver still runs when its owner's language is absent — e.g. csharp's
   * UI-bridge resolver joins VB/XAML code-behind in a pure-VB MAUI project.
   */
  dispatchLanguages?: readonly Language[];
  /**
   * The language DESCRIBES an API rather than implementing it — OpenAPI,
   * GraphQL SDL, WSDL, JSight. Its routes state a served surface and carry no
   * handler code: the cross-tier linker prefers the implementing route when
   * both exist, and symbol links never treat its "functions" as code.
   */
  apiContract?: boolean;
  /**
   * The role words the code generators of this contract format append to the class they write for a tag or
   * service (`PlayerService`, `PlayerApi`, `PlayerClient`: openapi-generator, hey-api, NSwag). Core reads a
   * generated class's stem — the name without its role word — to join an imported class to the contract
   * rows of the tag it is generated from; it names no word itself (`generatedClientName`, registry).
   */
  generatedClientRoleWords?: readonly string[];
  /**
   * The contract's operations are served only by a class tied to the service they belong to (gRPC: a class
   * extending or implementing protoc's generated base, or registered with it — see `grpcServiceOf`). A class
   * that merely has a method of the rpc's name is not a handler, so the cross-tier linkers never join the row to
   * a function by that name alone.
   */
  handlerByServiceTie?: boolean;
  /**
   * A non-relative import names a PACKAGE DIRECTORY, every file of which it
   * loads — Go `import "app/handler"`, Rust `mod` trees, Ruby load paths. The
   * component graph resolves such an import to the one project directory
   * whose path ends with the longest run of the import's segments (two
   * directories tied → no edge), and within it to the files declaring a name
   * the importer uses.
   */
  importsNameDirectories?: boolean;
  /**
   * The language's test cases (`FunctionInfo.testCase` of kind `case`) are run by a harness, never called: a keyword or
   * call of the same name must not resolve to one (a Robot test titled like the keyword it exercises). The symbol
   * linker keeps them out of its definition index; they stay rows of the file.
   */
  testCasesAreNoLinkTarget?: boolean;
  /**
   * Migration files of this ecosystem's tools, recognised by path convention
   * (`db/migrate/<version>_<name>.rb`, Flyway's `V2__x.sql`): each rule names
   * the ecosystem and the migration, or returns null. Read for every
   * discovered file whatever language owns it (a Prisma `migration.sql` is
   * the SQL plugin's file), so rules of different plugins must not overlap.
   */
  migrationFiles?: readonly MigrationFileRule[];
}

/**
 * A function a parser (ANTLR or tree-sitter) read in a regex language's file: its exact span and the calls in it,
 * spelled as that language's regex call patterns spell them, so everything downstream reads them as it reads the
 * regex path's.
 */
export interface ParsedFunctionSpan {
  /** As the language's function pattern names it (`M:connect`, `ServeHTTP`). */
  name: string;
  /** 1-based line the declaration starts on. */
  line: number;
  /** 1-based line its body ends on. */
  endLine: number;
  /** Absent when the language's function pattern decides it from the declaration line. */
  isExported?: boolean;
  /** A constructor, where its name does not say so (`FunctionInfo.isConstructor`). */
  isConstructor?: true;
  /** The template arguments of an explicit specialization (`FunctionInfo.specializedOn`). */
  specializedOn?: string[];
  /** The path an explicit specialization is written through (`FunctionInfo.specializedIn`). */
  specializedIn?: string;
  /** What the member takes as its object (`FunctionInfo.objectBinding`). */
  objectBinding?: ValueBinding;
  /** A constructor no conversion runs (`FunctionInfo.noConversion`). */
  noConversion?: true;
  /** What it is a member of is left open (`FunctionInfo.openOwner`). */
  openOwner?: true;
  /** The class whose body declares it, by name: a member the class pass could not read is still adopted by it, even on the class's own line. */
  owner?: string;
  calls: CallInfo[];
  /** What a test runner makes of it, where the parser reads a registration (a ScalaTest `"x" should "y" in { … }`) as the function (`FunctionInfo.testCase`). */
  testCase?: import("./analysis.js").FunctionInfo["testCase"];
  /** The function-value steps its body states (`FunctionInfo.valueFlow`). */
  valueFlow?: ValueFlowFact[];
}

/** The head of a class whose braces a parser front end read, for a class pass that reads heads by pattern to be checked against. */
export interface ParsedClassHead {
  /** Its simple name; absent on a class without one. */
  name?: string;
  /** 1-based lines the head starts on and its `{` stands on. */
  line: number;
  bodyLine: number;
  /** The simple names of the bases written as names. */
  bases: string[];
  /** The functions its braces hold directly, as `ParsedStructure.functions` names them. */
  members: Array<{ name: string; line: number }>;
}

/** What a parser front end reads from one file. */
export interface ParsedStructure {
  /** The functions, in source order; a nested one owns its calls, an anonymous one gives them to its owner. */
  functions: ParsedFunctionSpan[];
  /** Calls outside every function: the file's own statements, `<setup>` for a spec with `topLevelCalls`. */
  topLevelCalls: CallInfo[];
  /** Calls a type's own body makes outside every function (an ExUnit `test "x" do … end` block), for a plugin's post-processing to place. */
  moduleBodyCalls?: CallInfo[];
  /** The function-value steps the file's own statements state (`FileAnalysis.moduleValueFlow`). */
  moduleValueFlow?: ValueFlowFact[];
  /** The classes the file declares, for the plugin's post-processing to compare with what its class pass read. */
  classHeads?: ParsedClassHead[];
  /** The names the file declares as function types (`FileAnalysis.functionTypeAliases`). */
  functionTypeAliases?: string[];
  /** The names the file declares as a tuple or as nothing (`FileAnalysis.tupleTypeAliases`). */
  tupleTypeAliases?: string[];
  /** The names the file declares for any other type (`FileAnalysis.otherTypeAliases`). */
  otherTypeAliases?: string[];
  /** Syntax errors the parser recovered from. Any makes core keep the regex reading of the file. */
  syntaxErrors: number;
  /**
   * With errors, the 1-based line of the token a reader that stops at its first error stopped at, for the C-family
   * reading that drops the one conditional the error sits in (`readWithBranches`). Absent: the reader did not say.
   */
  errorLine?: number;
  /**
   * Other files the reading opened (absolute paths, sorted): headers a C file's macros come from. The reading depends
   * on their bytes as well as the file's, so the incremental cache re-reads the file when one of them changes.
   */
  reads?: string[];
}

/**
 * A parser for a `parsing: "regex"` language's functions and calls — an ANTLR4 (antlr4ng) grammar under the
 * `antlr` feature, or a tree-sitter grammar under the `tree-sitter` feature (both on by default, but for ANTLR in
 * a language that has both; core/feature-flags.ts). It replaces the regex path's function spans and calls; every other extractor of the
 * language's `regexSpec` still reads the lines, and a file it reads with a syntax error keeps the regex reading.
 */
export interface ParserFrontEnd {
  /** The grammar's name, as the feature names it (`antlr:go`, `tree-sitter:swift`). */
  grammar: string;
  /** Loaded on first use: the parsers are large and most runs never need them. `includeDirs`, when passed, are directories the file's build searches for a header. */
  load(): Promise<(source: string, macros?: BuildMacros, variant?: string, absolutePath?: string, includeDirs?: readonly string[]) => ParsedStructure>;
  /**
   * The extensions the grammar reads, when the language claims files it does not (Play's `conf/routes` is Scala's):
   * any other file keeps the regex reading without a parse. Absent: every file of the language.
   */
  extensions?: readonly string[];
}

/** A regex language's taint reader (`meta.regexTaint`); the file is parsed with the grammar its manifest registers. */
export interface RegexTaint {
  /** Source that can hold a handler at all; a file it does not match is never parsed. */
  gate: RegExp;
  /** The text the grammar gets, where it finds an error in right code; as long as the given one. The nodes have the text of the file. */
  parsed?(text: string): string;
  taint(tree: import("web-tree-sitter").Tree, sourceText: string, filePath: string, facts?: import("./analysis.js").TaintFacts): import("./analysis.js").SecurityIssue[];
}

/** An ANTLR front end (`meta.antlr`). */
export type AntlrFrontEnd = ParserFrontEnd;

/**
 * Per-language plugin metadata — the LAZY tier: everything the static
 * manifest doesn't carry (domain extractors, regex specs, AST/call hooks,
 * security rules, package knowledge). One meta per Language; a plugin
 * directory that covers a language family (java-kotlin, javascript) exports
 * one meta per member, each spreading its manifest so the static fields have
 * a single source of truth.
 *
 * Metas must stay leaf modules: import types, their own plugin code, and
 * shared leaf helpers only — never core or the registry.
 */
export interface LanguagePluginMeta extends LanguagePluginManifest {
  /**
   * The markup tags this file's components are used by when no import names them — Angular's
   * `@Component({ selector: 'app-club-card' })`. A screen rendering `<app-club-card>` uses this
   * file (core/screen-flow.ts composes a screen from what it renders).
   */
  componentTags?(analysis: FileAnalysis): string[];
  /** Parser for `parsing: "custom"` formats (e.g. .dfm). */
  customParse?(rawSource: string, relativePath: string): FileAnalysis;
  /**
   * Encoding used to read the file from disk (default "utf-8"). Formats that
   * can be BINARY (Delphi .dfm TPF0 streams) use "latin1" so every byte
   * survives round-tripping through the string (charCodeAt(i) === byte i) —
   * a utf-8 decode would collapse invalid sequences into U+FFFD.
   */
  sourceEncoding?: "utf-8" | "latin1";
  /** Regex extraction spec for `parsing: "regex"` languages (and tree-sitter parse-failure fallback). */
  regexSpec?: import("../extractors/plugins/shared/regex-base.js").RegexLangSpec;
  /**
   * Container-format preprocessing (e.g. Vue SFC): swap in the embedded
   * source/language before parsing, or skip the file entirely.
   * Return null to proceed with the file as-is.
   */
  preprocess?(rawSource: string, relativePath: string, context?: PreprocessContext): PreprocessOutcome | { skip: string } | null;
  /**
   * A file of one of the manifest's `adoptsSuffixes`, owned by another plugin: the outcome that reads it as this
   * plugin's language, or null to leave it to its owner's `preprocess`.
   */
  adopt?(rawSource: string, relativePath: string): PreprocessOutcome | null;
  /**
   * A fingerprint of what `preprocess` reads besides the file (a dbt project file and its schema YAMLs), or
   * undefined when none applies: an incremental run reuses a cached analysis only while it is unchanged. It is asked
   * for every file of every incremental run, so what is shared by many files has to be remembered by the plugin.
   */
  preprocessStamp?(absolutePath: string, projectRoot: string): string | undefined;

  /** Builtin/stdlib type names — never tracked as project type references. */
  builtinTypes?: ReadonlySet<string>;
  /**
   * Generic wrappers a member call passes straight through to their first
   * type argument — Rust `Arc`/`Box`/`Rc` (auto-deref), Python `Annotated`.
   * Lets an injected `repo: Arc<dyn UserRepo>` resolve `self.repo.find()`
   * against `UserRepo` (see `receiverTypeName` in shared/type-parser.ts).
   * A wrapper whose calls need an explicit hop (`Optional<T>.get()`,
   * `Lazy<T>.Value`) must NOT be listed.
   */
  transparentTypeWrappers?: readonly string[];
  /**
   * Generic wrappers whose first type argument is the value's own type for the library-receiver veto, though a member
   * call does not pass straight through them (Rust `Option`/`Result`: `if let Some(audit) = &self.audit` binds the
   * `AuditLog` the field wraps). Never an entry of `transparentTypeWrappers`: `opt.unwrap()` is the wrapper's call.
   */
  peeledTypeWrappers?: readonly string[];
  /**
   * The library supertypes of a library type, nearest first (Swift `NSMutableAttributedString` → `NSAttributedString`,
   * `UIButton` → `UIControl`, `UIView`, `UIResponder`): a member a project `extension` part of one of them declares is a
   * member of the type. Undefined for a type the language does not state. Unset: no library type has known supertypes.
   */
  librarySupertypes?(typeName: string): readonly string[] | undefined;
  /**
   * The declared type of a property a library class, or a library superclass of it, gives its instances (Swift
   * `UIViewController.view` is a `UIView`): what the name is in a project subclass that declares none of its own. Undefined
   * for a class or a property the language does not state. Unset: no library property is typed.
   */
  libraryPropertyType?(typeName: string, property: string): string | undefined;
  /**
   * Type names that compute a type from others (TypeScript `ReturnType`, `Awaited`, `Pick`, `Omit`, `Partial`):
   * a value declared with one is the computed type's, which names no library type.
   */
  typeOperators?: readonly string[];
  /** A type text that computes its type (TypeScript `typeof setup`, an indexed access `T['ctx']`): no library type either. */
  computedTypeText?: RegExp;
  /**
   * A class declared inside another is named by its path (`Paddock::Iterator`),
   * and a type written with one (`Paddock<K>::Iterator*`) means that class:
   * `receiverTypeName` keeps the path's class names instead of the last one.
   * With `lexicalConstants`, the path is looked up as the language resolves a
   * constant path (`League::Club` is the `Club` declared in `module League`).
   */
  nestedTypePaths?: boolean;
  /**
   * How the language WRITES a nested type's path where `nestedTypePaths` is on: `::` (the default, C++/Ruby) or
   * `.` (Swift `League.Table`). A class is named by its path joined with `::` whichever the source writes, and
   * a type text spelled with the separator is read as that path (`receiverTypeName`).
   */
  nestedTypeSeparator?: "." | "::";
  /**
   * A bare type name inside a class means that class's own nested type of the name, wherever the nested class
   * is declared (Swift looks the member type up first), in a subclass too, and where it is constructed (`Header()`)
   * — the plugin rewrites no type text to say so, as C++'s does where the text means it. Without it a declared
   * type naming a nested class of the same file is left as the plugin wrote it.
   */
  nestedTypesScopeBare?: boolean;

  /** Cyclomatic-complexity counting tables. */
  complexity?: LanguageComplexitySpec;
  /**
   * Control-flow role tables for the on-demand CFG (`clarifydoc cfg`). Absent
   * means the language has no control-flow view — the complexity number still
   * works, it just cannot be explained graphically.
   */
  controlFlow?: LanguageControlFlowSpec;
  /**
   * Control-flow tables for the regex tier — how this language's constructs
   * look in source text, for a language with no grammar. Ignored when
   * `controlFlow` is set, since a parse tree is always the better answer.
   */
  regexControlFlow?: LanguageRegexControlFlowSpec;
  /**
   * A parser for a regex language's functions and calls, tried before the regex patterns when the `antlr`
   * feature is on. A file it reads with a syntax error keeps the regex reading. Where the language has a `treeSitter`
   * reader too, that one is asked first, and the feature is off by default (`antlr:go`).
   */
  antlr?: AntlrFrontEnd;
  /**
   * A tree-sitter grammar for a regex language's functions and calls, tried before the regex patterns when the
   * `tree-sitter` feature is on. The grammar is the manifest's `grammar`, which registers it with parser-manager
   * without moving the language off the regex path.
   */
  treeSitter?: ParserFrontEnd;
  /**
   * Request-input taint for a language read by regex or ANTLR, which has no `ast.taint` hook: the file is parsed once
   * more with a tree-sitter grammar (the manifest's `grammar`, registered under `grammar` here) and the same
   * `handlerTaint` walk runs on that tree. Only while the `taint` feature is on, never on a test file, a generated
   * one or a tree with syntax errors (a recovered tree can join a statement to the next one's).
   */
  regexTaint?: RegexTaint;

  /** Language-specific security rules (see SecurityRule.priority). */
  securityRules?: readonly SecurityRule[];
  /** Pre-filter applied to source before security regexes run (e.g. strip Python strings/comments). */
  securityPreprocess?(sourceText: string): string;
  /**
   * Whether an offset of the scanned source lies inside a literal the language
   * writes as data (a quoted string, a regex literal): a rule's match that
   * starts there is no code (`message: "eval() …"`, `pattern: /httpOnly: false/`)
   * and is dropped. Raw rules (credentials) are matched wherever they are written.
   */
  securityInLiteral?(sourceText: string): (offset: number) => boolean;
  /**
   * Whether an offset of the scanned source is text of a string template that
   * hands its interpolated values over as parameters instead of writing them
   * into the text (a JavaScript tagged template). False wherever the language
   * cannot tell. Asked for the rules marked `interpolates`.
   */
  securityBoundTemplate?(sourceText: string): (offset: number) => boolean;
  /** Extra whole-file checks run after the regex rules (e.g. console.log counting). */
  securityPostScan?(lines: string[], filePath: string): SecurityIssue[];
  /** Skip security scanning entirely (resource formats). */
  skipSecurityScan?: boolean;

  /**
   * Third-party packages this language's ecosystem owns — drives the dependency
   * inventory's categorisation and framework derivation. Aggregated globally by
   * the registry (frameworks win over plain categories on a name collision).
   */
  knownPackages?: readonly KnownPackageRule[];
  /** Call roots that indicate an HTTP/API client (call-graph classification). */
  apiCallRoots?: readonly string[];
  /** Call roots that indicate a database/ORM object (call-graph classification). */
  dbCallRoots?: readonly string[];
  /**
   * A DB root that is also a common variable name counts only when the
   * receiver's declared type, where the code states one, is a database type:
   * `{ session: /^(?:Session|StatelessSession)$/ }` keeps Hibernate's
   * `session.save(x)` and drops a `FooSession session` whose `session.users()`
   * is no query. Keys are lower-case roots; the type is matched without its
   * package and type arguments.
   */
  dbRootTypes?: Readonly<Record<string, RegExp>>;

  /** AST/source-level extractor hooks. */
  ast?: AstExtractorHooks;
  /** Call extraction/classification hooks (see shared/call-graph.ts). */
  calls?: CallExtractionHooks;

  // ─── Domain extractors ───────────────────────────────────────────────────
  // The per-file extraction categories, carried on the meta so it is the ONLY
  // path from the registry to a plugin's heavy code (the domain index.ts files
  // dispatch via `pluginFor(language)`, they import no plugin modules).
  // Family plugins (javascript, java-kotlin) share ONE instance across their
  // member metas — instance identity is how project-level passes
  // (reconcileProjectEntities, resolveProjectDispatch) run each once.

  /** Route/endpoint extractor for tree-sitter languages (regex languages use `regexSpec.extractRoutes`). */
  routes?: RouteExtractor;
  /** Data-source extractor (API calls, DB/ORM reads, env vars, queue pub/sub). */
  dataSources?: DataSourceExtractor;
  /** Data-mutation extractor (setState/dispatch/assignment sites). */
  dataMutations?: DataMutationExtractor;
  /** ORM entity + relation extractor. */
  entities?: EntityExtractor;
  /** Function/class extractor for tree-sitter languages. */
  functionsClasses?: FunctionClassExtractor;
  /** Import/export extractor for tree-sitter languages. */
  importsExports?: ImportExportExtractor;
  /**
   * Project-level dispatch-indirection resolvers this plugin contributes
   * (MediatR, component emits, UI bridges). A resolver spanning several
   * languages rides on ONE owning meta; its `languages` field decides which
   * analyses it sees, and its `priority` fixes cross-plugin output order.
   */
  dispatchResolvers?: readonly DispatchResolver[];
  /**
   * Which entries of a record of call results a component reads at run time (`stores[props.kind]`, entries
   * `LocalType.key`) its users pick: built once per project from the analyses, then asked per read with the file, the
   * origin of the key (`CallInfo.indexOrigin`) and the entries' keys. Answers, for each entry the users' bindings
   * select, the binding sites (`SymbolLink.viaUsage`); null when it cannot tell (an entry key it cannot read, no
   * binding naming an entry) — the read then reaches every entry.
   */
  recordChoice?(analyses: readonly FileAnalysis[]): RecordChoice;
  /**
   * Names a framework puts in scope without an import line (Nuxt's
   * `composables/` and `utils/` exports): a project pass, run once before the
   * import index and the linker, that adds to each file the `ImportInfo` it
   * would have written for every such name it calls, so the call resolves as
   * an imported one. In memory only, never into the per-file JSON. Returns how
   * many imports it added. Shared by a family's metas (run once by identity).
   */
  autoImports?: (analyses: FileAnalysis[]) => number;
  /**
   * Project passes this plugin runs once after per-file analysis, before
   * imports are indexed and calls linked: routes a build plugin generates from
   * a folder of page files, a component's external template read from the file
   * it names. Each reads what it needs from disk, adds to `analyses` in memory
   * (never to the per-file JSON) and returns how many facts it added. Run in
   * the order listed, each once (a family's metas share one array).
   */
  projectPasses?: readonly ProjectPass[];
  /**
   * Project-level route passes this plugin contributes (inherited controller
   * route templates, urlconf includes, router registrations). Each sees the
   * analyses of its `languages` plus the `ProjectContext`, and rewrites
   * `routes` before mounts compose and before the symbol linker anchors them.
   */
  routeResolvers?: readonly RouteResolver[];
  /**
   * How this language's declared types and properties serialize as JSON —
   * what the request-schema pass (`core/request-schemas.ts`) needs to turn a
   * route's body parameter into an OpenAPI-shaped schema. The pass owns the
   * recursion, class lookup and inheritance flattening; the plugin only says
   * what one type text means and what one property is called on the wire.
   */
  requestSchema?: RequestSchemaHooks;
  /**
   * The gRPC service a stub type or stub-building call names, by protoc's
   * naming for this language (`pb.OrderServiceClient` /
   * `pb.NewOrderServiceClient()` → `OrderService`, `GreeterStub`,
   * `OrderServiceGrpc.newBlockingStub()`, `Greeter.GreeterClient`). `spelling`
   * is a declared type or a local's initializer as `callChainText` writes it.
   * `certain` when the spelling is protoc's own; an uncertain one (a
   * dynamically loaded client class) counts only when a `.proto` in the
   * project declares the service. Core's gRPC client pass
   * (`core/grpc-clients.ts`) reads only this.
   */
  grpcStubService?: (spelling: string, file: FileAnalysis, project?: readonly FileAnalysis[]) => { service: string; certain: boolean } | null;
  /**
   * The gRPC service a class implements, read off protoc's generated base for
   * it (`CartService.CartServiceBase`, `…Grpc.…ImplBase`, `…Servicer`, an
   * embedded `Unimplemented…Server`, `…::Service`), a `ClassInfo.grpcService`
   * stamp from a generated register call, or null: the class whose methods
   * serve that `.proto` service's rpcs.
   */
  grpcServiceOf?: (cls: ClassInfo) => string | null;
  /**
   * True when a function nothing in the scan calls could still have a caller
   * outside it — a library's exported registrar, a module's default export
   * invoked as the module, or an app factory another process starts. Core then
   * keeps API routes declared in that function (`RouteInfo.declaredIn` /
   * `mountedFrom`). Absent: those routes are dropped.
   */
  keepUncalledRoutes?(fn: FunctionInfo, file: FileAnalysis, analyses: readonly FileAnalysis[]): boolean;
  /**
   * How this language's toolchain finds files — what dead-code analysis
   * (`core/dead-code.ts`) needs to tell a file nothing loads from one that is
   * loaded by convention. Declaring it opts the language's files into being
   * JUDGED. A language whose files are found by namespace, package or
   * autoload convention (C#, Java, PHP, Rails) must leave it unset: an import
   * graph cannot prove those unreachable. Family plugins share ONE instance,
   * so core loads it once.
   */
  reachability?: ReachabilityHooks;
}

export interface ReachabilityHooks {
  /**
   * Once per analysis: read what the ecosystem's toolchain config says about
   * entry points (package.json `main`/`bin`/`exports`/`scripts`, …) and
   * return the model core resolves every file of the language through.
   */
  load(ctx: ReachabilityLoadContext): Promise<ReachabilityModel>;
}

export interface ReachabilityLoadContext {
  /** Absolute path of the analyzed root. */
  projectRoot: string;
  /** Project roots, posix and project-relative; "" is the analyzed root. */
  roots: readonly string[];
  /** Every analyzed file (posix, project-relative). */
  files: ReadonlySet<string>;
}

export interface ReachabilityModel {
  /**
   * Files the toolchain starts from, read from manifests (package.json
   * `main`, `bin`, `exports`, files named in `scripts`), with the reason.
   * Their exports are public API — never reported unused.
   */
  manifestEntries: ReadonlyArray<{ file: string; reason: string }>;
  /**
   * Why a file is loaded by a framework or tool by convention rather than by
   * import (a Next.js page, a `*.config.ts`, a Storybook story), or null.
   * `relPath` is relative to the file's own project root; `frameworks` are
   * the framework ids detected for the analysis.
   */
  entryReason(
    analysis: FileAnalysis,
    relPath: string,
    frameworks: ReadonlySet<string>,
    /** The file's source text, read on demand (an `@main` attribute, a `__FILE__ == $0` guard). */
    readSource?: () => string | undefined,
  ): string | null;
  /**
   * Names a file declares that OTHER files use without naming the file — a
   * C# or Java type referenced across its namespace/package, a PHP class
   * autoloaded on first use, a C function called through a header, a Ruby
   * constant Zeitwerk loads. When set, any reachable file whose text contains
   * one of these names (as a whole identifier, comments and strings
   * included) reaches this file. Over-matching only keeps code alive.
   */
  declaredNames?(analysis: FileAnalysis, source: string | undefined): readonly string[];
  /**
   * The declared names are case-insensitive (Apex): a mention matches whatever its case, so
   * `clubservice.promote()` reaches `ClubService`, and `configMentions` holds lower-case names. Only this model's names are folded.
   */
  foldNames?: boolean;
  /**
   * Identifiers the toolchain reads from configuration the model scanned at
   * load — AndroidManifest components, `web.xml` servlets, an `.app.src`
   * application module, types named in `appsettings.json`. A file declaring
   * one is an entry point: the framework instantiates it by that name.
   */
  configMentions?: ReadonlySet<string>;
  /**
   * Files compiled as ONE unit (a Go package is its directory): reaching any
   * file of a unit reaches all of them. null = the file is its own unit.
   */
  unitOf?(filePath: string): string | null;
  /**
   * Why a file is run by a TOOL rather than being part of the program — a
   * migration, a script under `scripts/`, a tool config, a Storybook story.
   * Such a file keeps what it loads alive and is never reported, but it is
   * no evidence of where the program starts, so it anchors nothing (a
   * project whose only "entry" is a migration is not judged). Same arguments
   * as `entryReason`, which is asked first.
   */
  passiveReason?(
    analysis: FileAnalysis,
    relPath: string,
    frameworks: ReadonlySet<string>,
    readSource?: () => string | undefined,
  ): string | null;
  /** Files consumed without being imported (ambient `.d.ts`): never judged. */
  isAmbient?(filePath: string): boolean;
  /**
   * Resolve a module specifier as written in `fromFile` to the project files
   * it loads. `[]` = an external package (precisely nothing local); null = it
   * looks local but cannot be pinned down (an alias the model doesn't know).
   * Several files = all of them load (a Python import runs every package
   * `__init__` on the way) or the target is ambiguous; core treats all as
   * reached. `specifiers` are the import's bound names, for languages where
   * a name can be a module (`from pkg import mod`).
   */
  resolve(fromFile: string, source: string, specifiers?: readonly string[]): string[] | null;
  /**
   * Whether this language's imports name what they use precisely enough to
   * report unused exports. False where a module is used through a qualified
   * path (`processor::run()`) or an import keeps only its alias — the files
   * are still judged. Default true.
   */
  judgeExports?: boolean;
  /**
   * The own-file scan for a language judged by `exports`: of the unused export `names`, those the file itself reads
   * outside their declaration and export lines (`exportLines`, 1-based), so dropping the `export` keeps the code
   * compiling (`own-file-only`). The language's syntax decides what a declaration and a comment are. Absent: no
   * export is `own-file-only`.
   */
  ownFileUses?(source: string, names: readonly string[], exportLines: ReadonlySet<number>): ReadonlySet<string>;
  /**
   * The exports to judge in a file, for a language whose files declare no `exports` (a Go package's capitalized
   * functions and types). Used with `exportUses`; `unit` is the non-test files of the file's compilation unit,
   * for rules that read the whole unit (a package that loads code by reflection is never judged: return []).
   */
  declaredExports?(
    analysis: FileAnalysis,
    source: string | undefined,
    unit: readonly FileAnalysis[],
  ): ReadonlyArray<{ name: string; kind: ExportInfo["kind"]; line: number }>;
  /**
   * Whether other programs may import this file's exports though nothing inside the project does (a Go package of an
   * application module that sits outside `internal/` and `cmd/`): its unused exports are rows whose confidence is
   * `AMBIGUOUS`, since "unused" means only "unused inside this project". Absent: no file is.
   */
  importableExports?(analysis: FileAnalysis): boolean;
  /**
   * What a file uses of other files' exports, when imports do not say it: `names` are bare names read in the
   * file's own compilation unit (`Shared()` beside its declaration, declarations themselves left out), `qualified` are names read through an
   * import (`club.Register` → `{ source: "<import path>", name: "Register" }`; name `"*"` = every export, a dot
   * import). Core resolves `source` with `resolve` and walks names exactly: a namesake elsewhere never counts.
   * Over-matching only keeps code alive. When set, import specifiers request no names by themselves.
   */
  exportUses?(
    analysis: FileAnalysis,
    source: string | undefined,
  ): { names: readonly string[]; qualified: ReadonlyArray<{ source: string; name: string }> };
  /** Resolve a `FileAnalysis.pathReferences` entry (globs allowed) to project files. */
  resolvePath(fromFile: string, ref: string): string[];
  /**
   * Files a template tag used WITHOUT an import may render (auto-imported or
   * globally registered components). Optional; core counts every candidate
   * as reached.
   */
  resolveTag?(fromFile: string, tag: string): string[];
}

/** What a declared type text denotes, for JSON serialization. */
export type TypeShape =
  | { kind: "scalar"; schema: import("./analysis.js").JsonSchemaNode }
  | { kind: "array"; element: string }
  | { kind: "map"; value: string }
  | { kind: "object"; name: string }
  /** `object`/`dynamic`/`JsonElement` — anything goes. */
  | { kind: "any" };

export interface RequestSchemaHooks {
  /**
   * Where a handler parameter binds from, for a framework whose handler
   * signature lives in another file than the route (Laravel `Ctl#action`,
   * Rails, VB, Rust, Dart) or carries no annotation at all. Called by the
   * project-level join for every parameter of a resolved handler; return null
   * for "nothing can be said" (the join then keeps the parameter with
   * `binding: null`), or a binding of `services` for framework-injected types
   * (`Request`, `Response`, `Context`) so a reader can skip them. The path
   * token rule (`{id}` → route) is applied by the join before this is asked.
   */
  bindParam?(param: import("./analysis.js").ParamInfo, route: import("./analysis.js").RouteInfo):
    import("./analysis.js").RouteParamBinding | null;
  /** Split the nullable marker off a type text (`int?` → `{ type: "int", nullable: true }`). */
  unwrapNullable(type: string): { type: string; nullable: boolean };
  /** Classify a (non-nullable) type text. */
  describeType(type: string): TypeShape;
  /** Property name as serialized (`[JsonPropertyName("x")]`, else the framework's default casing). */
  serializedName(prop: import("./analysis.js").PropertyInfo): string;
  /** Whether the property is part of the serialized shape at all (public instance, not ignored). */
  isSerialized(prop: import("./analysis.js").PropertyInfo): boolean;
  /** Whether a request must carry the property. */
  isRequired(prop: import("./analysis.js").PropertyInfo): boolean;
  /**
   * Whether a class's `implements` are parents whose properties it carries, as
   * its `extends` is (OpenAPI `allOf` over several refs) — flattened after it.
   */
  composesImplements?: boolean;
}

/** What a `projectCommands` reader sees of one project root. */
export interface ProjectRootView {
  /** Names directly in the root (files and directories). */
  entries: readonly string[];
  /** A file under the root, by relative path; undefined when absent or unreadable. */
  read(rel: string): string | undefined;
  /** Whether a path exists under the root. */
  exists(rel: string): boolean;
}

export interface ProjectCommandSpec {
  /** The commands the root's files state or imply; empty when the language's files are not there. */
  commands(root: ProjectRootView): ProjectCommand[];
}

export interface ProjectCommand {
  kind: "build" | "test" | "start" | "dev" | "lint";
  /** As a person types it at the project root: `npm test`, `go test ./...`, `./gradlew build`. */
  command: string;
  /** Where it was read: `package.json scripts.test`, `go.mod`. */
  source: string;
}

/** A migration file recognised by its path: its ecosystem and the migration's name, or null. */
export type MigrationFileRule = (path: string) => { ecosystem: MigrationInfo["ecosystem"]; name: string } | null;

/** A language's rules for what makes a type satisfy a structural interface. */
export interface StructuralMatch {
  /**
   * A declared type as written, normalized for comparison (spacing, package
   * qualifiers, aliases of the top type). `result` is a method's return type.
   * `null` when it is unstated or names a type parameter, which stands for any.
   */
  typeKey(type: string | null, result: boolean): string | null;
  /**
   * The named types a written type mentions, in order, each with the package qualifier before it (`map[string]*pb.Order` →
   * `string`, `Order` of `pb`). Core compares the packages declaring them where two types have one key: a name two packages
   * each declare is two types. Absent where a name says enough.
   */
  typeNames?(type: string): readonly { name: string; qualifier?: string }[];
  /** The method name is visible only inside its own package (Go: lowercase first letter). */
  packagePrivate(name: string): boolean;
  /**
   * Method sets depend on the receiver kind (Go): a method with `FunctionInfo.pointerReceiver` belongs to the type
   * only where some file uses the type by address (`FileAnalysis.addressedTypes`); a type only ever used as a value
   * has the value-receiver methods alone.
   */
  receiverKinds?: true;
}

/** What a marker predicate is told about a matched file. */
export interface ProjectMarkerContext {
  /** The directory holding the file, relative to the analysis root, posix-style (`""` at the root). */
  dir: string;
  /** The file's text, read on demand. */
  text(): Promise<string>;
}

/** A file that marks a sub-project root: `**\/name` or `**\/*.ext`, matched case-insensitively. */
export interface ProjectMarkerSpec {
  pattern: string;
  /** The sub-project kind the marker states (`SubProject.kind`). A kind has one priority across every plugin naming it. */
  kind: string;
  /**
   * Which kind a directory takes when several markers meet there: the lowest wins. A .NET project with a
   * frontend `package.json` is dotnet; the repository-root `package.json` (the highest number) wins only when nothing else applies.
   */
  priority: number;
  /** Whether this match is a project root at all; a marker the predicate refuses marks nothing. */
  isProjectRoot?(file: ProjectMarkerContext): boolean | Promise<boolean>;
}
