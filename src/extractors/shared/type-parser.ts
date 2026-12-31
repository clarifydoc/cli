import type { Language, TypeReference, TypeUsageKind, Confidence } from "../../types/analysis.js";
import type { LanguagePluginManifest } from "../../types/language-plugin.js";
import { splitTopLevel as splitTopLevelWith } from "./split-top-level.js";
import { isBuiltinType } from "./builtin-types.js";

/** Context shared between every TypeReference emitted from the same site. */
export interface TypeRefContext {
  filePath: string;
  language: Language;
  /** Outer source line — used as both the ref's line and the dedup key seed. */
  line: number;
  /** Containing function/method/class name — surfaced in the report's site list. */
  sourceSymbol: string;
  /** Containing class, if any — feeds class→class edges in the class graph. */
  sourceClass?: string;
}

/**
 * Parse a type annotation and push one TypeReference per non-builtin
 * identifier into `out`. Used by both the FileAnalysis-walking extractor
 * and the AST-level extractor so the emission rules stay in lock-step:
 *
 *   - `base` parser results carry `kindAtBase` (parameter/return/field/...)
 *   - `generic-arg` results always become `"generic-arg"`
 *   - `union-member` inherits the base kind so `User | Admin` as a
 *     parameter counts both as parameter-User AND parameter-Admin
 *
 * `confidenceOverride` defaults to EXTRACTED; pass INFERRED for synthesised
 * references (e.g. `new SomeClass(...)` discovered via AST walk).
 */
export function emitTypeRefs(
  rawType: string,
  kindAtBase: TypeUsageKind,
  ctx: TypeRefContext,
  out: TypeReference[],
  confidenceOverride: Confidence = "EXTRACTED",
): void {
  const parsed = parseTypeRefs(rawType, ctx.language);
  for (const p of parsed) {
    const finalKind: TypeUsageKind = p.kind === "generic-arg" ? "generic-arg" : kindAtBase;
    // Defence in depth — parser already filters but skip just in case.
    if (isBuiltinType(p.typeName, ctx.language)) continue;
    const ref: TypeReference = {
      rawType: p.rawType === rawType ? rawType : p.rawType,
      typeName: p.typeName,
      usageKind: finalKind,
      sourceFile: ctx.filePath,
      sourceLine: ctx.line,
      sourceSymbol: ctx.sourceSymbol,
      confidence: confidenceOverride,
    };
    if (ctx.sourceClass) ref.sourceClass = ctx.sourceClass;
    out.push(ref);
  }
}

/**
 * Parse a type annotation string into a list of base type identifiers,
 * dropping built-ins and surface decoration (optionals, arrays, pointers,
 * unions). Returns one record per identifier found, tagged with whether the
 * identifier was the outermost type or a generic-arg / union-member.
 *
 * Handles the shapes ClarifyDoc's extractors emit today:
 *   - Optionals:   `User?`, `User | null`, `User | undefined`, `Optional<User>`, `Optional[User]`
 *   - Arrays:      `User[]`, `Array<User>`, `List<User>`, `IEnumerable<User>`, `[]User` (Go), `Vec<User>`
 *   - Generics:    `Promise<User>`, `Map<string, User>`, `Dict[str, User]` (Python)
 *   - Unions:      `User | Admin`, `Union[User, Admin]`
 *   - References:  `*User`, `&User`, `&mut User`, `User*`, `&'a User`
 *   - Pascal:      `TList<TUser>`
 *   - Tuples:      `(home: User, judge: Admin)`, one reference per element, where the language's plugin reads them
 *
 * Anything not parseable just yields a single base-typed reference with the
 * cleaned string — better to emit a slightly wrong rawType than to drop the
 * usage entirely.
 */

export interface ParsedTypeRef {
  /** The original (or cleaned) type token as it appeared in source. */
  rawType: string;
  /** Bare identifier the user can match against ClassInfo.name. */
  typeName: string;
  /** Outermost identifier (`base`) vs. type-argument (`generic-arg`) vs. union member. */
  kind: "base" | "generic-arg" | "union-member";
}

/**
 * Return all non-builtin type identifiers found in `typeStr`. Empty when the
 * string is null, empty, or contains only built-ins.
 */
export function parseTypeRefs(typeStr: string | null | undefined, language: Language): ParsedTypeRef[] {
  if (!typeStr) return [];
  const cleaned = typeStr.trim();
  if (!cleaned) return [];

  const refs: ParsedTypeRef[] = [];
  collectRefs(cleaned, language, "base", refs);
  return dedup(refs);
}

function collectRefs(input: string, language: Language, kindAtThisLevel: ParsedTypeRef["kind"], out: ParsedTypeRef[]): void {
  const elements = parenthesizedTuple(input, language);
  if (elements) {
    for (const element of elements) collectRefs(element, language, "generic-arg", out);
    return;
  }
  const stripped = stripDecoration(input, language);
  if (!stripped) return;

  // Top-level split on `|` (union) and `&` (intersection in TS).
  // Must respect bracket nesting so `Map<string, A | B>` doesn't split on the
  // inner `|`.
  const unionParts = splitTopLevel(stripped, ["|", "&"]);
  if (unionParts.length > 1) {
    for (const part of unionParts) {
      collectRefs(part, language, kindAtThisLevel === "base" ? "union-member" : "generic-arg", out);
    }
    return;
  }

  // Detect `name<args>` or `name[args]` (Python generic syntax).
  const generic = matchGeneric(stripped);
  if (generic) {
    const outerName = generic.name;
    if (outerName && isIdentifier(outerName) && !isBuiltinType(outerName, language)) {
      out.push({ rawType: input, typeName: outerName, kind: kindAtThisLevel });
    }
    const args = splitTopLevel(generic.body, [","]);
    for (const arg of args) {
      collectRefs(arg, language, "generic-arg", out);
    }
    return;
  }

  // Plain identifier — for languages with `::` namespacing (Perl/C++) keep
  // the full qualified name; otherwise fall back to the last dotted segment
  // (Java `com.example.User` → `User`, Python `models.user.User` → `User`).
  if (PRESERVE_DOUBLE_COLON.has(language) && /::/.test(stripped)) {
    if (isQualifiedIdentifier(stripped) && !isBuiltinType(stripped, language)) {
      out.push({ rawType: input, typeName: stripped, kind: kindAtThisLevel });
      return;
    }
  }
  const ident = lastIdent(stripped);
  if (ident && isIdentifier(ident) && !isBuiltinType(ident, language)) {
    out.push({ rawType: input, typeName: ident, kind: kindAtThisLevel });
  }
}

/** Reads a tuple type written in parentheses, per language (the manifest's `tupleElementsOf`). Pushed in by the registry. */
const TUPLE_ELEMENTS = new Map<Language, NonNullable<LanguagePluginManifest["tupleElementsOf"]>>();

/** Called by the registry while aggregating plugin metas. */
export function registerTupleElements(language: Language, read: LanguagePluginManifest["tupleElementsOf"]): void {
  if (read) TUPLE_ELEMENTS.set(language, read);
}

/** The element types of `(home: Player, judge: Referee)`, `(Player home, Referee judge)?`: labels are no types. Null for any other type. */
function parenthesizedTuple(input: string, language: Language): readonly string[] | null {
  const type = input.trim().replace(/[?!]$/, "");
  if (!type.startsWith("(")) return null;
  const elements = TUPLE_ELEMENTS.get(language)?.(type);
  return Array.isArray(elements) ? elements : null;
}

/**
 * Languages where `::` is a meaningful namespace separator and class
 * identifiers retain the full path. Keeping the full qualified form
 * prevents `Catalyst::Controller` from collapsing to `Catalyst` (a
 * different, unrelated namespace).
 */
const PRESERVE_DOUBLE_COLON = new Set<Language>(["perl"]);

const QUALIFIED_IDENT_RE = /^[A-Za-z_$][A-Za-z0-9_$]*(?:::[A-Za-z_$][A-Za-z0-9_$]*)*$/;

function isQualifiedIdentifier(s: string): boolean {
  return QUALIFIED_IDENT_RE.test(s);
}

/**
 * Remove syntactic decoration that wraps a real type identifier:
 *   - leading/trailing whitespace
 *   - leading `*` / `&` / `&mut ` / `&'a ` / `mut ` (Rust)
 *   - leading `*const ` / `*mut ` (Rust raw pointers)
 *   - trailing `?` (nullability)
 *   - trailing `[]` (array)
 *   - trailing `*` (C-style pointer)
 *   - leading `[]` (Go slice) and `map[...]` (Go map — strip key, keep value)
 *   - leading `chan ` (Go channel)
 *   - leading `dyn ` / `impl ` (Rust trait objects)
 *
 * Exported so language plugins can reuse the same modifier-stripping logic
 * instead of maintaining their own variant.
 */
export function stripTypeModifiers(input: string, language: Language): string {
  return stripDecoration(input, language);
}

/**
 * Simple class name of a raw type annotation: `List<Account>` → "List",
 * `a.b.Foo?` → "Foo". Null when what remains isn't a plain identifier.
 * The one shared normalizer for declared-type strings — the symbol linker
 * compares `FunctionInfo.localTypes` entries (produced by plugins) against
 * its class catalog, so both ends MUST normalize identically.
 */
export function simpleTypeName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const bare = raw.split("<")[0]!.replace(/\?/g, "").trim();
  const simple = bare.split(".").pop() ?? "";
  return /^[A-Za-z_]\w*$/.test(simple) ? simple : null;
}

/**
 * Generic wrappers a member call passes straight through, per language —
 * `self.repo.find()` on a `repo: Arc<dyn UserRepo>` field calls UserRepo's
 * `find` (Rust auto-deref); `Optional[UserRepo]` / `Annotated[UserRepo,
 * Depends(…)]` are typing-only in Python. Pushed in by the registry from
 * `meta.transparentTypeWrappers`; this module stays a leaf.
 */
const TRANSPARENT_WRAPPERS = new Map<Language, ReadonlySet<string>>();

/** Called by the registry while aggregating plugin metas. */
export function registerTransparentTypeWrappers(language: Language, wrappers: readonly string[] | undefined): void {
  if (wrappers && wrappers.length > 0) TRANSPARENT_WRAPPERS.set(language, new Set(wrappers));
}

/** Per language: wrappers peeled for the library-receiver veto, type operators, and computed-type text. */
const PEELED_WRAPPERS = new Map<Language, ReadonlySet<string>>();
const TYPE_OPERATORS = new Map<Language, ReadonlySet<string>>();
const COMPUTED_TYPE_TEXT = new Map<Language, RegExp>();

/** Called by the registry while aggregating plugin metas. */
export function registerLibraryTypeFacts(language: Language, peeled: readonly string[] | undefined, operators: readonly string[] | undefined, computed: RegExp | undefined): void {
  if (peeled && peeled.length > 0) PEELED_WRAPPERS.set(language, new Set(peeled));
  if (operators && operators.length > 0) TYPE_OPERATORS.set(language, new Set(operators));
  if (computed) COMPUTED_TYPE_TEXT.set(language, computed);
}

/**
 * The type a value declared as `raw` is, for deciding whether it is a library's: references, `dyn`/`mut` and every
 * wrapper the language states (`transparentTypeWrappers`, `peeledTypeWrappers`) peeled down to the innermost argument
 * (`Option<Arc<AuditLog>>` is `AuditLog`). Null when the text states no type to decide on: a wrapper with no argument
 * (`std::sync::Arc` of `Arc::new(...)`), a type operator, a computed type text. With `members`, the type whose
 * members a call on the value reaches: a `peeledTypeWrappers` wrapper is then the value's type, so null
 * (`Option<String>`'s `as_ref()` is `Option`'s).
 */
export function libraryReceiverType(raw: string, language: Language, members = false): string | null {
  if (COMPUTED_TYPE_TEXT.get(language)?.test(raw)) return null;
  const transparent = TRANSPARENT_WRAPPERS.get(language);
  const peeled = PEELED_WRAPPERS.get(language);
  const operators = TYPE_OPERATORS.get(language);
  const last = (name: string): string => name.split(/\\|::|\./).pop() ?? "";
  let s = raw.trim();
  for (let guard = 0; guard < 12; guard++) {
    const ref = /^&(?:'\w+\s+)?(?:mut\s+)?(.+)$/s.exec(s) ?? /^(?:dyn|impl|mut)\s+(.+)$/s.exec(s);
    if (ref) { s = ref[1]!.trim(); continue; }
    const generic = matchGeneric(s);
    const name = last(generic ? generic.name : s);
    if (operators?.has(name)) return null;
    if (!transparent?.has(name) && !peeled?.has(name)) break;
    if (members && !transparent?.has(name)) return null;
    const args = generic ? splitTopLevel(generic.body, [","]) : [];
    if (args.length === 0) return null;
    s = args[0]!.trim();
  }
  return s;
}

/**
 * Languages whose nested classes are named by their path (`Paddock::Iterator`):
 * a type written so keeps that path, so it means the nested class and not
 * another of the bare name. Pushed in by the registry from `meta.nestedTypePaths`.
 */
const NESTED_TYPE_PATHS = new Map<Language, "." | "::">();

/** Called by the registry while aggregating plugin metas. */
export function registerNestedTypePaths(language: Language, on: boolean | undefined, separator?: "." | "::"): void {
  if (on) NESTED_TYPE_PATHS.set(language, separator ?? "::");
}

/** Languages whose type `Right.Builder` keeps its owner path (`ownerPathTypes`); classes keep their bare names. */
const OWNER_PATH_TYPES = new Set<Language>();
/** The `ownerPathTypes` languages whose namespaces are capitalized (`ownerPathNamespaces`). */
const OWNER_PATH_NAMESPACES = new Set<Language>();

/** Called by the registry while aggregating plugin metas. */
export function registerOwnerPathTypes(language: Language, on: boolean | undefined, namespaces?: boolean): void {
  if (!on) return;
  OWNER_PATH_TYPES.add(language);
  if (namespaces) OWNER_PATH_NAMESPACES.add(language);
}

/** `com.example.Right.Builder` → `Right.Builder`: the capitalized names at the end of a dotted path (two or more), else null. */
export function ownerTypePath(s: string): string | null {
  if (!s.includes(".")) return null;
  const parts = s.split(".").map((p) => p.trim());
  if (parts.some((p) => !/^[A-Za-z_$][\w$]*$/.test(p))) return null;
  let i = 0;
  while (i < parts.length && !/^[A-Z]/.test(parts[i]!)) i++;
  const tail = parts.slice(i);
  return tail.length >= 2 && tail.every((p) => /^[A-Z]/.test(p)) ? tail.join(".") : null;
}

/**
 * `league::Paddock::Iterator` → `Paddock::Iterator`: the class names at the end of a
 * `::` path, namespaces (lowercase, by convention) and template arguments left off;
 * null when fewer than two remain.
 */
function nestedTypePath(s: string, separator: "." | "::"): string | null {
  if (!s.includes(separator)) return null;
  const parts = s.split(separator).map((p) => p.replace(/<.*$/s, "").trim());
  if (parts.some((p) => !/^[A-Za-z_]\w*$/.test(p))) return null;
  let i = 0;
  while (i < parts.length && !/^[A-Z]/.test(parts[i]!)) i++;
  const tail = parts.slice(i);
  return tail.length >= 2 && tail.every((p) => /^[A-Z]/.test(p)) ? tail.join("::") : null;
}

/** Union members that only add absence — `Foo | null` (or PHP's `Foo|false` failure value) still dispatches to Foo. */
const ABSENT_TYPES: ReadonlySet<string> = new Set(["null", "undefined", "None", "NoneType", "nil", "void", "false"]);

/**
 * The class a value of declared type `raw` dispatches member calls to — what
 * the symbol linker resolves `x.method()` against when `x` is an injected
 * field, a parameter or a typed local. Conservative by design: null when the
 * value is a collection, an ambiguous union or intersection, a builtin, or
 * anything that is not plainly ONE named type, because a wrong receiver type
 * produces a confident wrong link.
 *
 *   `?Repo`, `Repo?`, `Repo!`, `Repo|null`, `Repo | undefined`, `*Repo`,
 *   `&'a dyn Repo`, `"Repo"`, `App\Repo\Repo`, `pkg.Repo`         → Repo
 *   `Arc<dyn Repo + Send>`, `Optional[Repo]` (registered wrappers)  → Repo
 *   `IRepository<User>`                                           → IRepository
 *   `Repo[]`, `[]Repo`, `[Repo]`, `map[string]Repo`, `A | B`       → null
 *
 * Where namespaces are capitalized (`ownerPathNamespaces`), a dotted path is ambiguous (`Left.Builder` or a namespace
 * path), so the owner path is kept only for a caller that asks (`keepOwnerPath`) and resolves it; others get the leaf.
 */
export function receiverTypeName(raw: string | null | undefined, language: Language, keepOwnerPath = false): string | null {
  if (!raw) return null;
  const wrappers = TRANSPARENT_WRAPPERS.get(language);
  let s = raw.trim();
  for (let guard = 0; guard < 12; guard++) {
    s = s.trim();
    if (!s) return null;
    // Quoted forward reference (`"UserRepo"` in a Python annotation).
    if (/^(['"])[^'"]+\1$/.test(s)) { s = s.slice(1, -1); continue; }
    // Nullability / implicit unwrap.
    if (s.startsWith("?")) { s = s.slice(1); continue; }
    if (s.endsWith("?") || s.endsWith("!")) { s = s.slice(0, -1); continue; }
    // References, pointers, trait objects, declaration modifiers.
    const ref = /^&(?:'\w+\s+)?(?:mut\s+)?(.+)$/s.exec(s);
    if (ref) { s = ref[1]!; continue; }
    // `any P` / `some P` are Swift existential/opaque spellings of P.
    const mod = /^(?:dyn|impl|mut|readonly|final|const|lateinit|any|some)\s+(.+)$/s.exec(s);
    if (mod) { s = mod[1]!; continue; }
    // One enclosing pair of parentheses (Swift `(any P)?`) — only when it
    // encloses the whole text, so `(Int) -> Int` is left alone.
    if (s.startsWith("(") && s.endsWith(")") && matchClose(s, 0, "(", ")") === s.length - 1) { s = s.slice(1, -1); continue; }
    if (/^\*[A-Za-z_]/.test(s)) { s = s.slice(1); continue; }
    // Collections and channels are not a receiver of the element's methods
    // (VB spells an array `Name()`).
    if (s.endsWith("[]") || s.endsWith("()") || s.startsWith("[") || s.startsWith("map[") || /^(?:<-\s*)?chan\b/.test(s)) return null;
    // VB generics: `IStore(Of String)` is the generic type `IStore`.
    const vbGeneric = /^([\w.]+)\s*\(\s*Of\s.+\)$/is.exec(s);
    if (vbGeneric) { s = vbGeneric[1]!; continue; }
    // Rust bounds (`dyn Repo + Send + Sync`): the trait is the first one.
    const bounds = splitTopLevel(s, ["+"]);
    if (bounds.length > 1) {
      const first = bounds.find((b) => !b.startsWith("'"));
      if (!first) return null;
      s = first;
      continue;
    }
    const union = splitTopLevel(s, ["|"]);
    if (union.length > 1) {
      const present = union.filter((m) => !ABSENT_TYPES.has(m.trim()));
      if (present.length !== 1) return null;
      s = present[0]!;
      continue;
    }
    // An intersection (`Club & { badge: string }`) has every member's members: with one named type left once the
    // inline object types are dropped, that type is the receiver. Two named types decide nothing.
    const intersection = splitTopLevel(s, ["&"]);
    if (intersection.length > 1) {
      const named = intersection.filter((m) => !m.trim().startsWith("{"));
      if (named.length !== 1 || named.length === intersection.length) return null;
      s = named[0]!;
      continue;
    }
    const generic = matchGeneric(s);
    if (generic) {
      const name = generic.name.split(/\\|::|\./).pop() ?? "";
      const args = splitTopLevel(generic.body, [","]);
      // Python's typing forms (bracket syntax only: Java's `Optional<Repo>`
      // is a real container whose calls go through `.get()`).
      if (generic.close === "bracket" && (name === "Union" || name === "Optional")) {
        const present = args.filter((a) => !ABSENT_TYPES.has(a.trim()));
        if (present.length !== 1) return null;
        s = present[0]!;
        continue;
      }
      if (wrappers?.has(name)) {
        // A lifetime (`MutexGuard<'_, Club>`) is no type.
        const held = args.find((a) => !/^\s*'\w+\s*$/.test(a));
        if (!held) return null;
        s = held;
        continue;
      }
      s = generic.name;
      continue;
    }
    break;
  }
  const separator = NESTED_TYPE_PATHS.get(language);
  if (separator) {
    const path = nestedTypePath(s, separator);
    if (path) return path;
  }
  if (OWNER_PATH_TYPES.has(language) && (keepOwnerPath || !OWNER_PATH_NAMESPACES.has(language))) {
    const path = ownerTypePath(s);
    // A platform owner (`Map.Entry`) holds a platform type: no project class of that leaf is it.
    // With capitalized namespaces the path may start in one: the leaf alone says whether a platform type is meant.
    if (path) {
      const parts = path.split(".");
      return isBuiltinType(parts[0]!, language) || (OWNER_PATH_NAMESPACES.has(language) && isBuiltinType(parts[parts.length - 1]!, language)) ? null : path;
    }
  }
  const simple = s.split(/\\|::|\./).filter(Boolean).pop() ?? "";
  if (!/^[A-Za-z_$][\w$]*$/.test(simple)) return null;
  if (ABSENT_TYPES.has(simple) || isBuiltinType(simple, language)) return null;
  return simple;
}

/**
 * The named types a value of declared type `raw` may be when the type text states SEVERAL: a union
 * (`Club | Player`, absent members such as `null` left out) or an intersection (`Club & Named`, inline object
 * types left out). Each member goes through {@link receiverTypeName}; a member that names no class (a collection,
 * a builtin, a function type) makes the whole list null, since the value may then be that and no candidate decides.
 * Null for text stating one type (that is `receiverTypeName`'s) or more than `max` candidates.
 */
export function receiverTypeCandidates(raw: string | null | undefined, language: Language, max = 8): { names: string[]; kind: "union" | "intersection" } | null {
  if (!raw) return null;
  let s = raw.trim();
  // One enclosing pair of parentheses around the whole text.
  while (s.startsWith("(") && s.endsWith(")") && matchClose(s, 0, "(", ")") === s.length - 1) s = s.slice(1, -1).trim();
  const union = splitTopLevel(s, ["|"]);
  const intersection = union.length > 1 ? [] : splitTopLevel(s, ["&"]);
  const kind = union.length > 1 ? "union" : intersection.length > 1 ? "intersection" : null;
  if (!kind) return null;
  const members = (kind === "union" ? union.filter((m) => !ABSENT_TYPES.has(m.trim())) : intersection.filter((m) => !m.trim().startsWith("{"))).map((m) => m.trim());
  if (members.length < 2 || members.length > max) return null;
  const names: string[] = [];
  for (const m of members) {
    const name = receiverTypeName(m, language);
    if (!name) return null;
    if (!names.includes(name)) names.push(name);
  }
  return names.length >= 2 ? { names, kind } : null;
}

function stripDecoration(input: string, _language: Language): string {
  let s = input.trim();
  if (!s) return "";

  // Repeat until stable.
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s.trim();

    // Go map[Key]Value → Value
    const goMap = /^map\s*\[[^\]]*\]\s*(.+)$/.exec(s);
    if (goMap) { s = goMap[1]!; continue; }

    // Go slice []Type → Type
    if (s.startsWith("[]")) { s = s.slice(2).trim(); continue; }

    // Go channel `chan T` / `<-chan T` / `chan<- T`
    if (s.startsWith("<-chan ")) { s = s.slice(7).trim(); continue; }
    if (s.startsWith("chan<- ")) { s = s.slice(7).trim(); continue; }
    if (s.startsWith("chan ")) { s = s.slice(5).trim(); continue; }

    // A path from the top level: C++ / Ruby `::Club` → `Club`
    if (s.startsWith("::")) { s = s.slice(2).trim(); continue; }

    // Rust trait objects
    if (s.startsWith("dyn ")) { s = s.slice(4).trim(); continue; }
    if (s.startsWith("impl ")) { s = s.slice(5).trim(); continue; }

    // Rust references
    const refMatch = /^&(?:'\w+\s+)?(?:mut\s+)?(.+)$/.exec(s);
    if (refMatch) { s = refMatch[1]!; continue; }
    if (s.startsWith("mut ")) { s = s.slice(4).trim(); continue; }

    // Rust raw pointers
    if (s.startsWith("*const ")) { s = s.slice(7).trim(); continue; }
    if (s.startsWith("*mut ")) { s = s.slice(5).trim(); continue; }

    // C/C++/Go pointer prefix `*User`
    if (s.startsWith("*") && s.length > 1 && /^[A-Za-z_]/.test(s.slice(1))) {
      s = s.slice(1).trim(); continue;
    }

    // Trailing `?` (nullable)
    if (s.endsWith("?")) { s = s.slice(0, -1).trim(); continue; }

    // Trailing `!`: never null in GraphQL (`[Player!]!`), unwrapped by itself in Swift (`[Player]!`).
    // Alone or after an arrow (`fn() -> !`) it is Rust's type of what does not return.
    if (s.endsWith("!")) {
      const rest = s.slice(0, -1).trim();
      if (rest && !rest.endsWith("->")) { s = rest; continue; }
    }

    // Trailing array brackets `[]`
    if (s.endsWith("[]")) { s = s.slice(0, -2).trim(); continue; }

    // Trailing C-style pointer `User*` / `User&`
    if (/(?<![*&])[*&]+$/.test(s)) { s = s.replace(/(?<![*&])[*&]+$/, "").trim(); continue; }

    // Surrounding parentheses
    if (s.startsWith("(") && s.endsWith(")") && bracketsBalanced(s.slice(1, -1))) {
      s = s.slice(1, -1).trim(); continue;
    }
  }
  return s;
}

/** Match `Name<args>` or `Name[args]` (Python). Returns null if not a generic shape. */
function matchGeneric(input: string): { name: string; body: string; close: "angle" | "bracket" } | null {
  const open = firstUnescapedOpen(input);
  if (open === -1) return null;
  const opener = input[open]!;
  const closer = opener === "<" ? ">" : "]";
  const close = matchClose(input, open, opener, closer);
  if (close === -1) return null;
  // Must be the final character (or have only whitespace after).
  if (input.slice(close + 1).trim() !== "") return null;
  const name = input.slice(0, open).trim();
  const body = input.slice(open + 1, close).trim();
  return { name, body, close: opener === "<" ? "angle" : "bracket" };
}

function firstUnescapedOpen(s: string): number {
  // Find the first `<` or `[` after at least one non-space character.
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (c === "<" || c === "[") return i;
  }
  return -1;
}

function matchClose(s: string, openIdx: number, opener: string, closer: string): number {
  let depth = 0;
  let i = openIdx;
  while (i < s.length) {
    const c = s[i]!;
    if (c === opener) depth++;
    else if (c === closer) {
      depth--;
      if (depth === 0) return i;
    }
    i++;
  }
  return -1;
}

/**
 * Split `s` on any top-level occurrence of `seps`. Respects nesting of
 * `<>`, `[]`, `()` and `{}` so commas inside generics don't trigger.
 */
function splitTopLevel(s: string, seps: readonly string[]): string[] {
  return splitTopLevelWith(s, { anyOf: seps.join(""), brackets: "()[]{}<>", quotes: "", trim: true, dropBlank: true });
}

function bracketsBalanced(s: string): boolean {
  let depth = 0;
  for (const c of s) {
    if (c === "(" || c === "<" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === ">" || c === "]" || c === "}") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

const IDENT_RE = /^[\p{ID_Start}_$][\p{ID_Continue}$]*$/u;

function isIdentifier(s: string): boolean {
  return IDENT_RE.test(s);
}

/** For dotted names like `Models.User` or `com.example.User`, return the last segment. */
function lastIdent(s: string): string {
  const cleaned = s.trim();
  const lastDot = cleaned.lastIndexOf(".");
  const last = lastDot >= 0 ? cleaned.slice(lastDot + 1) : cleaned;
  // Also strip any trailing whitespace + remaining decorators we missed; never inside a name (`Clubé` is not `Club`).
  return last.replace(/[^\p{ID_Continue}$].*$/u, "").trim();
}

function dedup(refs: ParsedTypeRef[]): ParsedTypeRef[] {
  const seen = new Set<string>();
  const out: ParsedTypeRef[] = [];
  for (const r of refs) {
    const key = `${r.typeName}::${r.kind}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(r);
    }
  }
  return out;
}

/** `Foo<A, B<C>>` → `{ name: "Foo", args: ["A", "B<C>"] }`; a non-generic → `{ name, args: [] }`. */
export function splitGeneric(type: string): { name: string; args: string[] } {
  const lt = type.indexOf("<");
  if (lt < 0 || !type.endsWith(">")) return { name: type, args: [] };
  const inner = type.slice(lt + 1, -1);
  const args: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "<") depth++;
    else if (ch === ">") depth--;
    else if (ch === "," && depth === 0) {
      args.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(inner.slice(start).trim());
  return { name: type.slice(0, lt), args };
}
