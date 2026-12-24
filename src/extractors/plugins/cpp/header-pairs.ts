/**
 * Pair each out-of-line C++ method definition with the declaration in an included header,
 * by name + normalized parameter types + owning class path. Ids stay `file::symbol`; the join
 * is two-way navigational `header-pair` symbol links (never written into per-file JSON — the join
 * depends on the header's text, so a cached `.cpp` would go stale when only the header moves).
 * Header prototypes are not ClassInfo methods (they would steal links from the .cpp definition),
 * so the pass re-reads the header text for the prototype line; those no analyzed body defines are
 * stated apart, as overloads a call may mean (`ClassInfo.declaredMembers`). Refuse `..` / absolute
 * includes when resolving import paths.
 */

import { posix } from "node:path";
import { readTextFile } from "../../../core/read-text-file.js";
import { insideRoot } from "../../../core/inside-root.js";
import { markOverloadLink } from "../../../core/symbol-dedup.js";
import { ownerIndex, parameterTypes } from "../../../core/owner-paths.js";
import type { ClassInfo, FileAnalysis, FunctionInfo, ParamInfo, SymbolLink, ValueBinding } from "../../../types/analysis.js";
import type { ProjectPass, ProjectPassContext } from "../../../types/language-plugin.js";
import { paramKey, referenceBinding } from "./arg-kinds.js";
import { namesTemplateParameter } from "./classes.js";
import { bodylessDeclarations, type BodylessDeclaration } from "./declared-defaults.js";

/** The files an include may name. */
export interface IncludeTargets {
  byPath: ReadonlyMap<string, FileAnalysis>;
  /** Their paths by file name: the ones an include's own path can end. */
  byName: ReadonlyMap<string, readonly string[]>;
}

const fileName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function includeTargets(files: readonly FileAnalysis[]): IncludeTargets {
  const byPath = new Map(files.map((a) => [a.filePath, a]));
  const byName = new Map<string, string[]>();
  for (const f of byPath.keys()) (byName.get(fileName(f)) ?? byName.set(fileName(f), []).get(fileName(f))!).push(f);
  return { byPath, byName };
}

/** Resolve an include to the path of one of `targets`, unique-or-nothing. */
export function resolveInclude(source: string, fromFile: string, { byPath, byName }: IncludeTargets): string | undefined {
  const cleaned = source.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || cleaned.includes("\0") || /^[\\/]/.test(cleaned) || /^[A-Za-z]:/.test(cleaned)) return undefined;
  if (cleaned.split("/").some((s) => s === "..")) return undefined;
  const dir = posix.dirname(fromFile);
  const beside = posix.normalize(posix.join(dir, cleaned));
  if (byPath.has(beside)) return beside;
  if (byPath.has(cleaned)) return cleaned;
  const ends = (byName.get(fileName(cleaned)) ?? []).filter((f) => f.endsWith("/" + cleaned));
  return ends.length === 1 ? ends[0] : undefined;
}

/** A declaration without a body standing in a class's own block. */
interface MemberPrototype extends BodylessDeclaration {
  /** The folded parameter key a definition pairs by. */
  key: string;
  /** The parameter types as written: what tells `const Kit&` from `Kit&&`, whose keys are one. */
  written: string;
  /** What it takes as its object (`FunctionInfo.objectBinding`): what tells `at(int)` from `at(int) const`. */
  objectBinding: ValueBinding;
}

/** What a member prototype takes as its object: nothing for a `static` one, else by what follows its parameters (`const`, `const &`, `&&`). */
function prototypeBinding({ tail, isStatic }: BodylessDeclaration): ValueBinding {
  if (isStatic) return "any";
  const [, readonly, reference] = /^(const\b)?(?:\s*volatile\b)?\s*(&&?)?/.exec(tail)!;
  return referenceBinding(!!readonly, reference) ?? "changeable";
}

/** The prototypes of a header's classes, by class and name. */
type ClassPrototypes = Map<ClassInfo, Map<string, MemberPrototype[]>>;

/** Parameter types as written, blanks left out. */
function writtenTypes(params: readonly ParamInfo[]): string {
  return params.map((p) => (p.typeAsWritten ?? p.type ?? "_").replace(/\s+/g, "")).join(",");
}

/**
 * The prototypes of `names` each class of a header declares, by class and name. A class's own block is the first brace opened
 * from its line on; a friend, a pure virtual member (a method of its own) and what stands in any deeper block are none.
 */
function memberPrototypes(header: FileAnalysis, text: string, names: ReadonlySet<string>): ClassPrototypes {
  const braces: number[] = [];
  const byBlock = new Map<number, MemberPrototype[]>();
  const heads = header.templateParameterNames ?? [];
  for (const d of bodylessDeclarations(text, (name) => names.has(name), braces)) {
    if (d.block < 0 || d.friend || /= 0$/.test(d.tail)) continue;
    // A parameter its own template head types (`T&& kit`) has no type, as in the definition it pairs with.
    if (d.templated) {
      for (const p of d.params) {
        if (!p.type || p.type.endsWith("[]") || !namesTemplateParameter(p.type, heads)) continue;
        p.typeAsWritten ??= p.type;
        p.type = null;
      }
    }
    (byBlock.get(d.block) ?? byBlock.set(d.block, []).get(d.block)!).push({ ...d, key: paramKey(d.params), written: writtenTypes(d.params), objectBinding: prototypeBinding(d) });
  }
  const out: ClassPrototypes = new Map();
  if (byBlock.size === 0) return out;
  // `braces` is in line order: each class takes the first block not opened before its line.
  let at = 0;
  for (const cls of [...header.classes].sort((a, b) => a.line - b.line)) {
    if (cls.extension) continue;
    while (at < braces.length && braces[at]! < cls.line) at++;
    const byName = new Map<string, MemberPrototype[]>();
    for (const p of byBlock.get(at) ?? []) if (p.line <= cls.endLine) (byName.get(p.name) ?? byName.set(p.name, []).get(p.name)!).push(p);
    // One of two written alike (one per `#if` branch) that is not `explicit` leaves it open for both.
    for (const alike of byName.values()) for (const p of alike) if (p.isExplicit && alike.some((q) => !q.isExplicit && q.written === p.written)) p.isExplicit = false;
    if (byName.size > 0) out.set(cls, byName);
  }
  return out;
}

/**
 * The prototype a definition's parameters name: the one of its folded key, of several (`const Kit&` beside `Kit&&`) the one of
 * its types as written, and then, where the reading states what the definition takes as its object, the one taking the same (`at(int) const` beside
 * `at(int)`). Prototypes written alike (one per `#if` branch) are the first.
 */
function prototypeOf(fn: FunctionInfo, candidates: readonly MemberPrototype[]): MemberPrototype | null {
  const key = paramKey(fn.params);
  let hits = candidates.filter((p) => p.key === key);
  if (hits.length > 1) {
    const written = writtenTypes(fn.params);
    hits = hits.filter((p) => p.written === written);
    // A definition after its class repeats no `static`: with no qualifier it is either's.
    if (hits.length > 1 && fn.objectBinding) hits = hits.filter((p) => p.objectBinding === fn.objectBinding || (fn.objectBinding === "unqualified" && (p.objectBinding === "changeable" || p.objectBinding === "any")));
  }
  return hits.length > 0 && hits.every((p) => p.tail === hits[0]!.tail) ? hits[0]! : null;
}

/** A free function that may be the member of a class: its name's owner path is the path of one another file declares. */
interface NamespacedMember {
  fn: FunctionInfo;
  className: string;
  namespace: string;
}

/**
 * Per file, the free functions of a namespace that is the path of a class another file declares (`void garage::park(int) {…}`
 * beside `class garage` in a header): the reading of one file cannot tell a lowercase class from a namespace. Where the
 * file sees no class of that path, the one the qualifier names through a using (`FunctionInfo.usedOwnerPaths`) of those the file `sees` declared; two are none.
 */
function namespacedMembers(cpp: readonly FileAnalysis[], sees: (file: string, declaring: string) => boolean): Map<FileAnalysis, NamespacedMember[]> {
  const classAt = new Map<string, { className: string; namespace: string; files: Set<string> }>();
  for (const a of cpp) {
    for (const c of a.classes) {
      if (c.extension) continue;
      const namespace = c.namespace ?? "";
      const path = namespace ? `${namespace}::${c.name}` : c.name;
      (classAt.get(path) ?? classAt.set(path, { className: c.name, namespace, files: new Set() }).get(path)!).files.add(a.filePath);
    }
  }
  const out = new Map<FileAnalysis, NamespacedMember[]>();
  for (const a of cpp) {
    for (const fn of a.functions) {
      if (!fn.namespace || fn.localTo) continue;
      let cls = classAt.get(fn.namespace);
      const seen = (c: { files: Set<string> }): boolean => [...c.files].some((f) => sees(a.filePath, f));
      if (fn.usedOwnerPaths && !(cls && seen(cls))) {
        const used = fn.usedOwnerPaths.flatMap((path) => classAt.get(path) ?? []).filter(seen);
        if (used.length === 1) cls = used[0];
      }
      if (cls) (out.get(a) ?? out.set(a, []).get(a)!).push({ fn, className: cls.className, namespace: cls.namespace });
    }
  }
  return out;
}

/** One declaration ↔ definition join the pass recorded (for symbol links and tests). */
export interface HeaderPair {
  className: string;
  method: string;
  definition: { file: string; line: number; symbol: string };
  declaration: { file: string; line: number; symbol: string };
}

/**
 * For each out-of-line definition (a method of an `extension` stub), pair it with the unique
 * prototype of the same name and parameter key in a header the definition's file includes.
 * Always recomputes (clears any cached `pairedWith`); links only — never rewrites per-file JSON.
 */
export const cppHeaderPairsPass: ProjectPass = {
  label: "C++ header pairs",
  async run(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<number> {
    const pairs = await collectHeaderPairs(analyses, ctx);
    ctx.pendingLinks?.push(...headerPairLinks(pairs));
    return pairs.length;
  },
};

/**
 * Pair definitions every run: clear any prior `pairedWith`, set it in memory for this run, and
 * return every join. The definition's owner-path / overload id is used on both ends so overloads
 * stay distinct on the header side too (prototypes are not ClassInfo methods).
 */
export async function collectHeaderPairs(analyses: FileAnalysis[], ctx: ProjectPassContext): Promise<HeaderPair[]> {
  const cpp = analyses.filter((a) => a.language === "cpp" || a.language === "c");
  if (cpp.length === 0) return [];
  const targets = includeTargets(cpp);
  const names = new Set<string>();
  for (const a of cpp) for (const c of a.classes) for (const m of c.methods) names.add(m.name);
  const prototypesIn = new Map<string, ClassPrototypes>();
  const prototypesOf = async (header: FileAnalysis): Promise<ClassPrototypes> => {
    let found = prototypesIn.get(header.filePath);
    if (found) return found;
    found = new Map();
    const abs = insideRoot(ctx.projectRoot, header.filePath);
    if (abs) {
      try { found = memberPrototypes(header, await readTextFile(abs), names); } catch { /* an unreadable header declares nothing here */ }
    }
    prototypesIn.set(header.filePath, found);
    return found;
  };
  // Stale `pairedWith` from an older written JSON must not skip recompute or pin a moved prototype line.
  for (const a of cpp) {
    for (const c of a.classes) {
      delete c.declaredMembers;
      for (const m of c.methods) delete m.pairedWith;
    }
    for (const fn of a.functions) delete fn.pairedWith;
  }
  const includes = new Map<string, Set<string>>();
  const includers = new Map<string, Set<string>>();
  for (const a of cpp) {
    const own = new Set<string>();
    for (const imp of a.imports ?? []) {
      const hit = resolveInclude(imp.source, a.filePath, targets);
      if (!hit || hit === a.filePath) continue;
      own.add(hit);
      (includers.get(hit) ?? includers.set(hit, new Set()).get(hit)!).add(a.filePath);
    }
    includes.set(a.filePath, own);
  }
  // A fragment sees what the headers including it declare, as `declarationOf` reads it.
  const membersByNamespace = namespacedMembers(cpp, (file, declaring) => includes.get(file)!.has(declaring) || !!includers.get(file)?.has(declaring));
  for (const members of membersByNamespace.values()) for (const { fn } of members) names.add(fn.name);
  const classesIn = new Map<string, Map<string, ClassInfo[]>>();
  const classesNamed = (header: FileAnalysis, name: string): readonly ClassInfo[] => {
    let byName = classesIn.get(header.filePath);
    if (!byName) {
      classesIn.set(header.filePath, (byName = new Map()));
      for (const c of header.classes) if (!c.extension) (byName.get(c.name) ?? byName.set(c.name, []).get(c.name)!).push(c);
    }
    return byName.get(name) ?? [];
  };
  /**
   * The one declaration of a definition in the class `name` of a header its file includes; for a fragment (`club_impl.inc`), of
   * the header including it. `namespace`: the class's, where the definition's qualifier states it; a header declaring the
   * class twice (one per `#if` branch) then says nothing, since a member's name does not tell them apart.
   */
  const declarationOf = async (a: FileAnalysis, name: string, def: FunctionInfo, namespace?: string): Promise<NonNullable<FunctionInfo["pairedWith"]> | null> => {
    for (const headers of [includes.get(a.filePath)!, includers.get(a.filePath)]) {
      const hits: Array<NonNullable<FunctionInfo["pairedWith"]>> = [];
      for (const file of headers ?? []) {
        const header = targets.byPath.get(file)!;
        const named = classesNamed(header, name);
        const cls = named[0];
        if (!cls || (namespace !== undefined && (named.length > 1 || (cls.namespace ?? "") !== namespace))) continue;
        const proto = prototypeOf(def, (await prototypesOf(header)).get(cls)?.get(def.name) ?? []);
        if (proto) hits.push(declarationAt(file, proto));
      }
      if (hits.length > 0) return hits.length === 1 ? hits[0]! : null;
    }
    return null;
  };
  const pairs: HeaderPair[] = [];
  for (const a of cpp) {
    const members = membersByNamespace.get(a) ?? [];
    const stubs = a.classes.filter((c) => c.extension);
    if (members.length === 0 && stubs.length === 0) continue;
    const ix = ownerIndex(a);
    for (const { fn, className, namespace } of members) {
      const hit = await declarationOf(a, className, fn, namespace);
      if (!hit) continue;
      const member = `${className}.${fn.name}`;
      fn.pairedWith = { ...hit, member };
      pairs.push({
        className,
        method: fn.name,
        definition: { file: a.filePath, line: fn.line, symbol: ix.functionSymbol(fn.name, fn.line) ?? fn.name },
        declaration: { file: hit.file, line: hit.line, symbol: fn.params.length > 0 ? `${member}(${parameterTypes(fn.params)})` : member },
      });
    }
    for (const stub of stubs) {
      for (const def of stub.methods) {
        const hit = await declarationOf(a, stub.name, def);
        if (!hit) continue;
        def.pairedWith = hit;
        const bare = `${stub.name}.${def.name}`;
        // Same id the definition will carry after qualify (overload params when they split the name).
        const symbol = ix.functionSymbol(bare, def.line)
          ?? (def.params && def.params.length > 0 ? `${bare}(${parameterTypes(def.params)})` : bare);
        pairs.push({
          className: stub.name,
          method: def.name,
          definition: { file: a.filePath, line: def.line, symbol },
          declaration: { file: hit.file, line: hit.line, symbol },
        });
      }
    }
  }
  await declareMembers(cpp, prototypesOf);
  return pairs;
}

/**
 * `ClassInfo.declaredMembers` of every class: its prototypes no body the reading holds pairs with, of a name some body of the
 * class bears. A body whose prototype is not known (a macro in its list, an unusual spelling) may be any prototype's of its name
 * and parameter count, so those declare no member of their own; nor does a deleted function (no call means it) or a template,
 * but for a constructor's, stated as `templated`: no overload a call may mean, it says what else converts to the class.
 */
async function declareMembers(cpp: readonly FileAnalysis[], prototypesOf: (header: FileAnalysis) => Promise<ClassPrototypes>): Promise<void> {
  const leaf = (path: string): string => path.split("::").pop()!;
  /** `file\0class\0name\0line` of each prototype a body in another file pairs with. */
  const paired = new Set<string>();
  /** `file\0class` of each class with such a body. */
  const definedElsewhere = new Set<string>();
  /** `class\0name\0count` (the class by its last name) of each body in another file whose prototype is not known. */
  const unpaired = new Set<string>();
  for (const a of cpp) {
    for (const c of a.classes) {
      if (!c.extension) continue;
      for (const m of c.methods) {
        if (!m.pairedWith) {
          unpaired.add(`${leaf(c.name)}\0${m.name}\0${m.params.length}`);
          continue;
        }
        definedElsewhere.add(`${m.pairedWith.file}\0${c.name}`);
        paired.add(`${m.pairedWith.file}\0${c.name}\0${m.name}\0${m.pairedWith.line}`);
      }
    }
    // `league::zone::lookup` of a lowercase class the reading took for a namespace is a free function of it: a body as well.
    for (const fn of a.functions) {
      const member = fn.pairedWith?.member;
      if (member) {
        const cls = `${fn.pairedWith!.file}\0${member.slice(0, member.lastIndexOf("."))}`;
        definedElsewhere.add(cls);
        paired.add(`${cls}\0${fn.name}\0${fn.pairedWith!.line}`);
      } else if (fn.namespace) unpaired.add(`${leaf(fn.namespace)}\0${fn.name}\0${fn.params.length}`);
    }
  }
  for (const a of cpp) {
    const named = new Map<string, number>();
    for (const c of a.classes) if (!c.extension) named.set(c.name, (named.get(c.name) ?? 0) + 1);
    for (const cls of a.classes) {
      if (cls.extension || named.get(cls.name)! > 1) continue;
      if (cls.methods.length === 0 && !definedElsewhere.has(`${a.filePath}\0${cls.name}`)) continue;
      const members: FunctionInfo[] = [];
      for (const [name, prototypes] of (await prototypesOf(a)).get(cls) ?? []) {
        const claimed = prototypes.filter((p) => paired.has(`${a.filePath}\0${cls.name}\0${name}\0${p.line}`));
        const own = cls.methods.filter((m) => m.name === name);
        if (own.length === 0 && claimed.length === 0) continue;
        const open = new Set<number>();
        for (const m of own) {
          // A body among the class's braces has no prototype; one after them has (`inline void Bus::Paint(int) {`).
          if (m.line <= cls.endLine) continue;
          const proto = prototypeOf(m, prototypes);
          if (!proto) {
            open.add(m.params.length);
            continue;
          }
          claimed.push(proto);
          m.pairedWith = declarationAt(a.filePath, proto);
        }
        for (const p of prototypes) {
          if (/= delete$/.test(p.tail)) continue;
          if (p.templated) {
            if (name === leaf(cls.name) && !claimed.includes(p)) members.push({ ...prototypeFunction(p), templated: true });
            continue;
          }
          const count = p.params.length;
          if (open.has(count) || unpaired.has(`${leaf(cls.name)}\0${name}\0${count}`)) continue;
          // One written alike (an `#if` branch's) is the same overload.
          if (claimed.some((c) => c.key === p.key && c.written === p.written && c.objectBinding === p.objectBinding)) continue;
          claimed.push(p);
          members.push(prototypeFunction(p));
        }
      }
      if (members.length > 0) cls.declaredMembers = members;
    }
  }
}

/** Where a prototype stands and what it says that its definition does not repeat (`FunctionInfo.pairedWith`). */
function declarationAt(file: string, p: MemberPrototype): NonNullable<FunctionInfo["pairedWith"]> {
  return { file, line: p.line, objectBinding: p.objectBinding, ...(p.isExplicit ? { noConversion: true as const } : {}) };
}

/** A prototype as a function of no body. */
function prototypeFunction(p: MemberPrototype): FunctionInfo {
  return { name: p.name, params: p.params, returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: p.line, endLine: p.line, objectBinding: p.objectBinding, ...(p.isExplicit ? { noConversion: true as const } : {}) };
}

/** Two-way symbol links for every header ↔ definition pair (traces and explain can follow them). */
export function headerPairLinks(pairs: readonly HeaderPair[]): SymbolLink[] {
  const out: SymbolLink[] = [];
  for (const p of pairs) {
    const forward: SymbolLink = {
      sourceFile: p.definition.file,
      sourceSymbol: p.definition.symbol,
      sourceLine: p.definition.line,
      callName: "declaration",
      targetFile: p.declaration.file,
      targetSymbol: p.declaration.symbol,
      targetLine: p.declaration.line,
      confidence: "EXTRACTED",
      strategy: "header-pair",
      relation: "reference",
      // Trace/explain join only — a .h ↔ .cpp pair is not a dependency or blast-radius edge.
      navigational: true,
    };
    const reverse: SymbolLink = {
      sourceFile: p.declaration.file,
      sourceSymbol: p.declaration.symbol,
      sourceLine: p.declaration.line,
      callName: "definition",
      targetFile: p.definition.file,
      targetSymbol: p.definition.symbol,
      targetLine: p.definition.line,
      confidence: "EXTRACTED",
      strategy: "header-pair",
      relation: "reference",
      navigational: true,
    };
    // Same bare `Class.method` on both ends until qualify: keep each overload's line in the dedup key.
    markOverloadLink(forward);
    markOverloadLink(reverse);
    out.push(forward, reverse);
  }
  return out;
}

/** Exported for tests: the parameter key a pair must share. */
export function cppPairParamKey(fn: FunctionInfo): string {
  return paramKey(fn.params ?? []);
}
