import type {
  FileAnalysis,
  Language,
  TypeReference,
  TypeUsageKind,
  ClassInfo,
  FunctionInfo,
} from "../types/analysis.js";
import {
  parseTypeRefs,
  emitTypeRefs,
  type ParsedTypeRef,
  type TypeRefContext,
} from "../extractors/shared/type-parser.js";
import { isBuiltinType } from "../extractors/shared/builtin-types.js";
import { classEncloses } from "./class-nesting.js";
import { dropShadowed } from "../extractors/shared/type-ref-helpers.js";
import { declaredSupertypes, importPrefixes } from "./typed-receivers.js";
import { manifestFor } from "../extractors/registry.js";

/**
 * Walk a FileAnalysis and emit TypeReferences for every type-position usage
 * captured by the extractors:
 *
 *   - class extends         → kind: "extends"
 *   - class implements      → kind: "implements"
 *   - method param.type     → kind: "parameter"   (in containing ClassName.method)
 *   - method returnType     → kind: "return"
 *   - property.type         → kind: "field"
 *   - top-level fn param    → kind: "parameter"
 *   - top-level fn return   → kind: "return"
 *
 * Each parsed identifier becomes its own TypeReference. Generic args inside a
 * field/parameter type produce additional `generic-arg` records so the user
 * can see e.g. that `List<User>` references both `List` (filtered as built-in
 * for most langs) and `User` (the project type).
 *
 * This pass uses ONLY what's already in FileAnalysis — no AST access. The
 * tree-sitter extractors in Phase B add variable annotations, casts, and
 * instantiations separately.
 */
export function extractTypeReferences(a: FileAnalysis, language: Language): TypeReference[] {
  const refs: TypeReference[] = [];

  const outerOf = outerShadows(a.classes);
  const prefixes = importPrefixes(a);
  for (const cls of a.classes) {
    emitClassRefs(cls, a, language, refs, outerOf(cls));
    // Class-method calls inside this class body: `User.find(id)`, `Foo.new(x)`.
    // The leading PascalCase identifier is the class being used.
    for (const method of cls.methods ?? []) {
      emitClassMethodCallRefs(method.calls, language, a.filePath, method.line, `${cls.name}.${method.name}`, cls.name, refs, prefixes);
    }
  }
  for (const fn of a.functions) {
    // Top-level functions have no enclosing class — pass undefined so file
    // nodes are used as the source in the class graph aggregator.
    emitFunctionRefs(fn, a.filePath, language, fn.name, undefined, refs);
    emitClassMethodCallRefs(fn.calls, language, a.filePath, fn.line, fn.name, undefined, refs, prefixes);
  }

  return refs;
}

/**
 * Type references a class declaration makes: its base class, interfaces,
 * property types, the entities an ORM model relates to and, through
 * `emitFunctionRefs`, each method's signature.
 */
function emitClassRefs(cls: ClassInfo, a: FileAnalysis, language: Language, refs: TypeReference[], outer: ReadonlySet<string> | undefined): void {
  const filePath = a.filePath;
  const classSymbol = cls.name;
  const baseCtx: TypeRefContext = { filePath, language, line: cls.line, sourceSymbol: classSymbol, sourceClass: cls.name };
  const own = boundNames(cls);
  const shadow = own && outer ? new Set([...own, ...outer]) : own ?? outer;
  const start = refs.length;

  // Only what the class declares is a supertype; an entity extractor's relation
  // targets in `implements` are associations, referenced from the relation's field.
  if (cls.extends) emitTypeRefs(cls.extends, "extends", baseCtx, refs);
  for (const iface of declaredSupertypes(cls, a).slice(cls.extends ? 1 : 0)) emitTypeRefs(iface, "implements", baseCtx, refs);
  for (const path of Object.values(cls.supertypePaths ?? {})) keepWrittenPath(refs, start, path);
  for (const r of a.entityRelations ?? []) {
    if (r.fromEntity === cls.name && (r.fromLine === undefined || r.fromLine === cls.line)) emitTypeRefs(r.toEntity, "field", { ...baseCtx, sourceSymbol: `${classSymbol}.${r.fromField}` }, refs);
  }

  // A type parameter the class binds (`class Squad<Car>`) is a placeholder in its supertypes and fields, not the project class of that name.
  dropShadowed(refs, start, shadow);

  for (const prop of cls.properties ?? []) {
    if (!prop.type) continue;
    const at = refs.length;
    emitWrittenType(prop.type, prop.typePath, "field", { ...baseCtx, sourceSymbol: `${classSymbol}.${prop.name}` }, refs);
    // A member the reader says never sees its class's type parameters (a static field) keeps them as project names.
    dropShadowed(refs, at, prop.seesOuterTypeParameters === false ? undefined : shadow);
  }

  for (const method of cls.methods ?? []) {
    emitFunctionRefs(method, filePath, language, `${classSymbol}.${method.name}`, cls.name, refs, shadow);
  }
}

/**
 * The type parameters of the classes a class is declared inside (a Java inner class reads its outer class's), built
 * once per file. A class a plugin says does not see them (`seesOuterTypeParameters: false`) sees none of them, and neither do the classes inside it.
 */
function outerShadows(classes: readonly ClassInfo[]): (cls: ClassInfo) => ReadonlySet<string> | undefined {
  const generic = classes.filter((c) => boundNames(c));
  if (generic.length === 0) return () => undefined;
  const statics = classes.filter((c) => c.seesOuterTypeParameters === false);
  const holds = classEncloses;
  return (cls) => {
    let out: Set<string> | undefined;
    for (const o of generic) {
      if (!holds(o, cls) || statics.some((s) => holds(o, s) && (s === cls || holds(s, cls)))) continue;
      for (const n of boundNames(o)!) (out ??= new Set()).add(n);
    }
    return out;
  };
}

/**
 * A type written through its namespace (`ParamInfo.typePath`, `ClassInfo.supertypePaths`: `\League\Model\Club`) is referenced by that path: an import
 * binding the bare name (`use Stadium\Club;`) says nothing about it.
 */
function keepWrittenPath(refs: TypeReference[], from: number, path: string | undefined): void {
  if (!path) return;
  for (const ref of refs.slice(from)) {
    if (path.endsWith(ref.typeName) && /\W/.test(path[path.length - ref.typeName.length - 1] ?? "")) ref.rawType = path;
  }
}

/** `emitTypeRefs` of a type that may be written through its namespace (`keepWrittenPath`). */
function emitWrittenType(type: string, path: string | undefined, kind: TypeUsageKind, ctx: TypeRefContext, refs: TypeReference[]): void {
  const start = refs.length;
  emitTypeRefs(type, kind, ctx, refs);
  keepWrittenPath(refs, start, path);
}

/** The names a class's or function's own type-parameter list binds. */
function boundNames(decl: { typeParameterNames?: string[]; typeParameters?: string[]; generic?: { typeParams: string[] } }): ReadonlySet<string> | undefined {
  const names = [...(decl.typeParameterNames ?? []), ...(decl.typeParameters ?? []), ...(decl.generic?.typeParams ?? [])];
  return names.length > 0 ? new Set(names) : undefined;
}

/**
 * Type references in one function's signature: its parameter and return types.
 */
function emitFunctionRefs(
  fn: FunctionInfo,
  filePath: string,
  language: Language,
  sourceSymbol: string,
  sourceClass: string | undefined,
  refs: TypeReference[],
  /** The type parameters the enclosing class binds. */
  classShadow?: ReadonlySet<string>,
): void {
  const ctx: TypeRefContext = { filePath, language, line: fn.line, sourceSymbol, sourceClass };
  const own = boundNames(fn);
  const start = refs.length;
  for (const param of fn.params ?? []) if (param.type) emitWrittenType(param.type, param.typePath, "parameter", ctx, refs);
  if (fn.returnType) emitWrittenType(fn.returnType, fn.returnTypePath, "return", ctx, refs);
  // `pick<Player>(p: Player): Player`: the name is the function's placeholder, whatever class of that name the project has.
  // A member the reader says never sees its class's type parameters (`class Squad<Player> { static make(p: Player) }`).
  const outer = fn.seesOuterTypeParameters === false ? undefined : classShadow;
  dropShadowed(refs, start, own && outer ? new Set([...own, ...outer]) : own ?? outer);
  // A test suite describing a type (`RSpec.describe Club do`) exercises it.
  if (fn.testCase?.subject) emitTypeRefs(fn.testCase.subject, "variable", ctx, refs);
}

/**
 * Convenience for tests / external consumers: parse a single annotation
 * directly. Mostly re-exports the parser so callers don't need to know the
 * shared module layout.
 */
export function parseAnnotation(typeStr: string | null | undefined, language: Language): ParsedTypeRef[] {
  return parseTypeRefs(typeStr, language);
}

/**
 * Recognise class-method-call patterns inside a function's call list.
 * `User.find(id)` / `User.new(x)` / `AuthService::authenticate(...)` carry
 * the class name as a prefix — the call graph already records the call, but
 * for the data-model axis we also want the type to show up as a reference.
 *
 * This is how Ruby (no static types), Python (duck-typed), and any language
 * with `ClassName.method()` syntax surface their data-model usage.
 *
 * Confidence is INFERRED because the call graph might also point at a
 * variable named the same as a class, and the deny-list filtering is the
 * main defence against noise.
 */
// Class-method-call recognisers. Hoisted so they aren't re-allocated per
// call in the per-file × per-method hot path.
//   DOT_CALL    — `Class.method(...)` (JS/Py/Ruby/...)
//   COLON_CALL  — `Class::method(...)` (Perl/C++/PHP) preserving full namespace
// One-level chains only — `Foo.Bar.baz` is more often an instance chain — but a class written through its
// package (`com.example.league.Fixtures.open`, `packagePathClass`) is read where the language declares packages.
const DOT_CALL = /^([A-Z][A-Za-z0-9_]*)\.[A-Za-z_]/;
const COLON_CALL = /^((?:[A-Z][A-Za-z0-9_]*)(?:::[A-Z][A-Za-z0-9_]*)*?)::[A-Za-z_]/;
const PACKAGE_NAME = /^[a-z][a-z0-9_]*$/;
const CAPITALIZED = /^[A-Z][A-Za-z0-9_]*$/;

/**
 * `com.example.league.Fixtures.Kickoff.open` (a call written through a package of two or more lowercase names, where the
 * language's files declare their package): the class the path names before its member, its last class name
 * (`Kickoff`), and that path as written (`com.example.league.Fixtures.Kickoff`), which the class graph resolves in the
 * written package. A capitalized name with no lowercase letter after a class is a constant (`Fixtures.MAX.get`), so
 * the class is the last one with a lowercase letter, or the first capitalized name when none has one (`UUID`).
 */
function packagePathClass(name: string): { typeName: string; rawType: string } | null {
  const segments = name.split(".");
  let k = 0;
  while (k < segments.length && PACKAGE_NAME.test(segments[k]!)) k++;
  if (k < 2) return null;
  let end = k;
  while (end < segments.length - 1 && CAPITALIZED.test(segments[end]!)) end++;
  if (end === k) return null;
  let at = end - 1;
  while (at > k && !/[a-z]/.test(segments[at]!)) at--;
  return { typeName: segments[at]!, rawType: segments.slice(0, at + 1).join(".") };
}

/** The class a longer call names behind an import prefix (`away.Club.open().train`), and that path as written (`away.Club`). */
function prefixedClass(name: string, prefixes: ReadonlySet<string>): { typeName: string; rawType: string } | null {
  const dot = name.indexOf(".");
  if (dot < 1 || !prefixes.has(name.slice(0, dot))) return null;
  const typeName = DOT_CALL.exec(name.slice(dot + 1))?.[1];
  return typeName ? { typeName, rawType: `${name.slice(0, dot)}.${typeName}` } : null;
}

/**
 * A `Class.method(…)` or `Class::method(…)` call references `Class`; emitted
 * once per type per symbol. One-level chains only, since `a.b.c` is usually
 * an instance chain.
 */
function emitClassMethodCallRefs(
  calls: import("../types/analysis.js").CallInfo[] | undefined,
  language: Language,
  filePath: string,
  fallbackLine: number,
  sourceSymbol: string,
  sourceClass: string | undefined,
  refs: TypeReference[],
  prefixes: ReadonlySet<string>,
): void {
  if (!calls || calls.length === 0) return;
  const seen = new Set<string>();
  const manifest = manifestFor(language);
  const packaged = !!(manifest?.importsDeclaredPackages || manifest?.importsNamePackages);
  for (const call of calls) {
    if (!call.name) continue;
    const dotMatch = call.name.match(DOT_CALL);
    const colonMatch = call.name.match(COLON_CALL);
    const byPackage = !dotMatch && !colonMatch && packaged ? packagePathClass(call.name) : null;
    const byPath = byPackage ?? (dotMatch || colonMatch ? null : prefixedClass(call.name, prefixes));
    const typeName = dotMatch?.[1] ?? colonMatch?.[1] ?? byPath?.typeName;
    if (!typeName) continue;
    if (isBuiltinType(typeName, language)) continue;

    // Dedup multiple `Class.x` / `Class.y` calls down to a single ref per
    // (line, type) so we don't multi-count one usage.
    const key = `${typeName}::${call.line}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const ref: TypeReference = {
      rawType: byPath?.rawType ?? typeName,
      typeName,
      usageKind: "instantiation",
      sourceFile: filePath,
      sourceLine: call.line ?? fallbackLine,
      sourceSymbol,
      confidence: "INFERRED",
    };
    if (sourceClass) ref.sourceClass = sourceClass;
    refs.push(ref);
  }
}
