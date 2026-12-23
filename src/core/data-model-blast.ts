import type {
  FileAnalysis,
  TypeReference,
  TypeUsageSummary,
  TypeUsageByFile,
  TypeUsageKind,
  Confidence,
  ClassGraph,
  ClassGraphNode,
  ClassGraphEdge,
} from "../types/analysis.js";
import { byOrdinal } from "./ordinal.js";
import { buildImportIndex, isExternalImportSource, type ImportIndex } from "./import-index.js";
import { buildClassIndex } from "./class-index.js";
import { bareSupertypeName, sameTypeSpace } from "./typed-receivers.js";
import type { ClassIndex } from "../types/project.js";
import { ormOf } from "./entity-graph.js";
import { SYNTHETIC_ENTITY } from "../extractors/entities/base.js";
import { declaresSchemaTypes, manifestFor, pluginFor } from "../extractors/registry.js";
import { ownerIndex, type OwnerIndex } from "./owner-paths.js";
import { hasMarker, markersOf } from "./markers.js";
import { inSeveralScopes, namedTwin, pathTo } from "./twin-classes.js";

/**
 * Where a type is split across files of one directory — a Go struct and the
 * stubs carrying its methods, a C# partial, a Swift extension, a C++ `.cpp`
 * beside its header (`LanguagePluginManifest.typesSpanFiles`) — the file that
 * stands for it: its richest declaration (a base class, then the most
 * properties, then the most methods, then the path — the same choice the
 * symbol linker makes). `${file}::${name}` → representative file, for parts
 * only; a type declared once maps to nothing. With `bySymbol`, the parts of a nested type are those of
 * one owner path (`Left.Builder` in two files, never `Left.Scope` with `Right.Scope`) and the key ends in
 * that path (`owner-paths.ts`); a top-level type is the same either way.
 */
export function splitTypeRepresentatives(analyses: FileAnalysis[], bySymbol = false): Map<string, string> {
  const groups = new Map<string, Array<{ file: string; cls: FileAnalysis["classes"][number]; symbol: string }>>();
  for (const a of analyses) {
    if (pluginFor(a.language)?.typesSpanFiles !== true) continue;
    const dir = a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1);
    const owners = bySymbol ? ownerIndex(a) : undefined;
    for (const cls of a.classes ?? []) {
      const symbol = owners ? owners.classSymbol(cls.name, cls.line) : cls.name;
      const key = `${dir}\0${a.language}\0${symbol}`;
      let list = groups.get(key);
      if (!list) groups.set(key, (list = []));
      list.push({ file: a.filePath, cls, symbol });
    }
  }
  const out = new Map<string, string>();
  for (const parts of groups.values()) {
    if (parts.length < 2) continue;
    const rank = (p: (typeof parts)[number]) => [p.cls.extends ? 1 : 0, p.cls.properties.length, p.cls.methods.length];
    const rep = [...parts].sort((x, y) => {
      const rx = rank(x), ry = rank(y);
      return ry[0]! - rx[0]! || ry[1]! - rx[1]! || ry[2]! - rx[2]! || byOrdinal(x.file, y.file);
    })[0]!.file;
    for (const p of parts) out.set(`${p.file}::${p.symbol}`, rep);
  }
  return out;
}

/**
 * Aggregate per-class type-blast records from per-file TypeReferences.
 *
 * Output: a Map keyed on the *defining* file path. Each entry is a list of
 * TypeUsageSummary objects, one per class/interface defined in that file
 * that has at least one inbound usage somewhere in the project. The map is
 * consumed by analyzer.ts which attaches the list to the matching
 * BlastRadiusInfo entry.
 *
 * The aggregator is deliberately separate from blast-radius.ts so the
 * file-level and type-level computations stay independent — file blast
 * depends on the component graph, type blast depends on type references.
 */

/**
 * The package a reference writes its type through (`TypeReference.rawType` `com.example.league.Fixtures` gives
 * `com.example.league`): its leading run of two or more lowercase names, or undefined when it writes none.
 */
function writtenPackage(ref: TypeReference): string | undefined {
  const raw = ref.rawType;
  if (!raw || raw === ref.typeName || !raw.includes(".")) return undefined;
  const names: string[] = [];
  for (const name of raw.split(".")) {
    if (!/^[a-z][a-z0-9_]*$/.test(name)) break;
    names.push(name);
  }
  return names.length >= 2 ? names.join(".") : undefined;
}

/**
 * The candidates (`fileOf` gives each one's file) a reference written through a package (`writtenPackage`) can mean:
 * those declared in that package, or in one it ends (a path written relative to an enclosing package); else none of the
 * source's type space that declares another package (the path names a library's class, or one generated into a package
 * no file declares, never such a project namesake), and once one is ruled out no other language's namesake either, only
 * a schema the type may be generated from (`declaresSchemaTypes`). A reference written without a package, or from a
 * language whose files declare none (`importsDeclaredPackages` / `importsNamePackages`), keeps them all.
 */
function inWrittenPackage<T>(
  ref: TypeReference,
  source: FileAnalysis,
  candidates: readonly T[],
  fileOf: (candidate: T) => string,
  byFile: ReadonlyMap<string, FileAnalysis>,
): readonly T[] {
  const pkg = writtenPackage(ref);
  if (!pkg || candidates.length === 0) return candidates;
  const manifest = manifestFor(source.language);
  if (!manifest?.importsDeclaredPackages && !manifest?.importsNamePackages) return candidates;
  const declared = (c: T): string | undefined => {
    const a = byFile.get(fileOf(c));
    return a ? a.packageName ?? a.declaredNamespace : undefined;
  };
  const inPackage = candidates.filter((c) => {
    const ns = declared(c);
    return !!ns && (ns === pkg || ns.endsWith(`.${pkg}`));
  });
  if (inPackage.length > 0) return inPackage;
  const inSpace = (c: T): boolean => {
    const a = byFile.get(fileOf(c));
    return !!a && sameTypeSpace(source.filePath, source.language, a.filePath, a.language);
  };
  const kept = candidates.filter((c) => !inSpace(c) || !declared(c));
  if (kept.length === candidates.length) return candidates;
  // A class of the source's own language was ruled out: another language's namesake is no likelier, a schema the type
  // may be generated from (an OpenAPI or protobuf message) still is.
  return kept.filter((c) => inSpace(c) || declaresSchemaTypes(byFile.get(fileOf(c))?.language));
}

export function aggregateTypeBlast(
  analyses: FileAnalysis[],
  importIndex: ImportIndex = buildImportIndex(analyses),
): Map<string /* filePath */, TypeUsageSummary[]> {
  // Step 1: build a name → [file] index. We pull from both ClassInfo and
  // type-shaped exports so TypeScript interfaces (kind: "interface") and
  // type aliases (kind: "type") get tracked too — those are not currently
  // captured in ClassInfo by the TS/JS extractor.
  const nameToFiles = new Map<string, string[]>();
  const classMeta = new Map<string /* file::name */, { line: number; isInterface: boolean }>();
  // A type split across files counts once, at its representative file.
  const splitRep = splitTypeRepresentatives(analyses);
  // `file::name` of a class its declaration marks `private`: nameable in its own file only.
  const privateTypes = new Set<string>();

  for (const a of analyses) {
    for (const cls of a.classes ?? []) {
      const defFile = splitRep.get(`${a.filePath}::${cls.name}`) ?? a.filePath;
      const arr = nameToFiles.get(cls.name) ?? [];
      if (!arr.includes(defFile)) arr.push(defFile);
      nameToFiles.set(cls.name, arr);
      if (hasMarker(cls, "private")) privateTypes.add(`${defFile}::${cls.name}`);
      if (defFile !== a.filePath) continue;

      // Heuristic for interface-vs-class: TS/Java/C# all store interfaces in
      // ClassInfo with no methods + no extends and may or may not have a
      // marker. Best signal: ClassInfo has methods (class) vs. no methods
      // (likely interface). Surfaced as a hint, not a hard guarantee.
      const isInterface = (cls.methods?.length ?? 0) === 0 && (cls.properties?.length ?? 0) > 0;
      classMeta.set(`${a.filePath}::${cls.name}`, { line: cls.line, isInterface });
    }

    // Fallback for type-shaped exports the language extractor didn't promote
    // to ClassInfo (TypeScript interfaces + type aliases + enums).
    for (const exp of a.exports ?? []) {
      if (exp.kind !== "interface" && exp.kind !== "type" && exp.kind !== "enum") continue;
      const arr = nameToFiles.get(exp.name) ?? [];
      if (!arr.includes(a.filePath)) arr.push(a.filePath);
      nameToFiles.set(exp.name, arr);
      const key = `${a.filePath}::${exp.name}`;
      if (!classMeta.has(key)) {
        classMeta.set(key, { line: exp.line, isInterface: exp.kind === "interface" });
      }
    }
  }

  // Step 2: resolve every TypeReference to a defining file. If a name has
  // multiple candidates, consult the importing file's import table to pick
  // the right one; otherwise mark AMBIGUOUS. (importIndex is shared from the
  // caller — see the default param above.)
  type ResolvedRef = TypeReference & { resolvedTargetFile: string };
  const resolved: ResolvedRef[] = [];
  const byFile = new Map(analyses.map((a) => [a.filePath, a]));

  for (const a of analyses) {
    for (const ref of a.typeReferences ?? []) {
      // A private class is no candidate of another file's reference; a type written through its package is that package's.
      const named = nameToFiles.get(ref.typeName);
      const visible = privateTypes.size === 0 ? named : named?.filter((f) => f === ref.sourceFile || !privateTypes.has(`${f}::${ref.typeName}`));
      const candidates = visible && inWrittenPackage(ref, a, visible, (f) => f, byFile);
      if (!candidates || candidates.length === 0) continue;

      let targetFile: string;
      let confidence: Confidence = ref.confidence ?? "EXTRACTED";

      if (candidates.length === 1) {
        targetFile = candidates[0]!;
      } else {
        // Prefer import-resolved candidate (the source file explicitly
        // imported this name from a known defining file).
        const importedFrom = importIndex.localFor(ref.sourceFile, ref.typeName);
        const sameFile = candidates.find((c) => c === ref.sourceFile);
        if (importedFrom && candidates.includes(importedFrom)) {
          targetFile = importedFrom;
        } else if (sameFile) {
          targetFile = sameFile;
        } else {
          // Fall back to first candidate but mark AMBIGUOUS so the report
          // can flag the uncertainty.
          targetFile = candidates[0]!;
          confidence = "AMBIGUOUS";
        }
      }

      resolved.push({
        ...ref,
        resolvedTargetFile: targetFile,
        confidence,
      });
    }
  }

  // Step 3: group by (targetFile, typeName).
  const grouped = new Map<string /* file */, Map<string /* typeName */, ResolvedRef[]>>();
  for (const r of resolved) {
    let byFile = grouped.get(r.resolvedTargetFile);
    if (!byFile) {
      byFile = new Map();
      grouped.set(r.resolvedTargetFile, byFile);
    }
    const list = byFile.get(r.typeName) ?? [];
    list.push(r);
    byFile.set(r.typeName, list);
  }

  // Step 4: build TypeUsageSummary entries per (file, typeName).
  const out = new Map<string, TypeUsageSummary[]>();

  for (const [filePath, byName] of grouped) {
    const summaries: TypeUsageSummary[] = [];
    for (const [typeName, refs] of byName) {
      const meta = classMeta.get(`${filePath}::${typeName}`);
      // Skip references whose "target" is not actually a class defined in
      // this file (can happen on collisions where we routed to a candidate
      // that didn't actually own this name in classMeta).
      if (!meta) continue;

      const usageByKind: Partial<Record<TypeUsageKind, number>> = {};
      const usedByFilesSet = new Set<string>();
      // Build per-file × per-kind index so the report can answer "where is
      // X used as a return type?" without recomputing client-side.
      const byFile = new Map<string, TypeUsageByFile>();
      for (const r of refs) {
        usageByKind[r.usageKind] = (usageByKind[r.usageKind] ?? 0) + 1;
        // Self-references (a class methods that mention themselves) don't
        // count as cross-file usage.
        if (r.sourceFile !== filePath) usedByFilesSet.add(r.sourceFile);

        let entry = byFile.get(r.sourceFile);
        if (!entry) {
          entry = { filePath: r.sourceFile, count: 0, byKind: {}, sites: [] };
          byFile.set(r.sourceFile, entry);
        }
        entry.count += 1;
        entry.byKind[r.usageKind] = (entry.byKind[r.usageKind] ?? 0) + 1;
        entry.sites.push({ symbol: r.sourceSymbol, line: r.sourceLine, kind: r.usageKind });
      }
      const usedByFiles = [...usedByFilesSet].sort();

      // Sort each file's sites by line for stable navigation; sort the
      // per-file list by count desc (top-impact callers first). Sites are
      // capped per file — `count` stays exact, and the viewer shows 12 with a
      // "+N more" badge anyway; unbounded site lists were a payload-size
      // driver on reflection-heavy corpora.
      const usagesByFile = [...byFile.values()];
      for (const entry of usagesByFile) {
        entry.sites.sort((a, b) => a.line - b.line);
        if (entry.sites.length > 20) entry.sites.length = 20;
      }
      usagesByFile.sort((a, b) => b.count - a.count || byOrdinal(a.filePath, b.filePath));

      const totalUsages = refs.length;
      const extendsCount = usageByKind.extends ?? 0;
      const implementsCount = usageByKind.implements ?? 0;
      const inheritanceCount = extendsCount + implementsCount;

      const impactScore = totalUsages + usedByFiles.length * 2 + inheritanceCount * 3;

      let level: TypeUsageSummary["level"] = "low";
      if (inheritanceCount >= 3 || totalUsages >= 20) level = "critical";
      else if (totalUsages >= 10 || usedByFiles.length >= 5) level = "high";
      else if (totalUsages >= 3 || usedByFiles.length >= 2) level = "medium";

      let changeRisk: TypeUsageSummary["changeRisk"] = "safe";
      const riskScore = totalUsages + usedByFiles.length * 2 + inheritanceCount * 4;
      if (riskScore >= 25 || inheritanceCount >= 4) changeRisk = "dangerous";
      else if (riskScore >= 8) changeRisk = "moderate";

      summaries.push({
        typeName,
        definedAt: meta,
        usageByKind,
        totalUsages,
        usedByFiles,
        usagesByFile,
        impactScore,
        level,
        changeRisk,
      });
    }
    // Sort summaries by impact descending so the most-referenced types come first.
    summaries.sort((a, b) => b.impactScore - a.impactScore || byOrdinal(a.typeName, b.typeName));
    out.set(filePath, summaries);
  }

  return out;
}

/** Map every TypeUsageKind onto the colour family the Architecture tab uses. */
const KIND_CATEGORY: Record<TypeUsageKind, "inheritance" | "data" | "function"> = {
  extends: "inheritance",
  implements: "inheritance",
  field: "data",
  variable: "data",
  "generic-arg": "data",
  parameter: "function",
  return: "function",
  cast: "function",
  instantiation: "function",
  constant: "data",
};

/** Pick the dominant category on an edge — the one with the most refs. */
function dominantCategory(byKind: Partial<Record<TypeUsageKind, number>>): ClassGraphEdge["category"] {
  const totals: Record<"inheritance" | "data" | "function", number> = {
    inheritance: 0, data: 0, function: 0,
  };
  for (const k of Object.keys(byKind) as TypeUsageKind[]) {
    const cat = KIND_CATEGORY[k];
    if (cat) totals[cat] += byKind[k] ?? 0;
  }
  // Tie-break: inheritance > data > function (most disruptive first).
  if (totals.inheritance > 0 && totals.inheritance >= totals.data && totals.inheritance >= totals.function) {
    return "inheritance";
  }
  if (totals.data > 0 && totals.data >= totals.function) return "data";
  return "function";
}

/**
 * Build the class-level dependency graph for the Architecture tab's Data
 * Models mode. Nodes are classes/interfaces; edges represent type-position
 * references between them (parameter, return, field, extends, etc.).
 *
 * Source class comes from `TypeReference.sourceClass` (set by both
 * extractors when a reference appears inside a class body). References made
 * from top-level functions are skipped — they have no class container so
 * they don't form class→class edges. They still feed file-level blast.
 */
export function buildClassGraph(
  analyses: FileAnalysis[],
  importIndex: ImportIndex = buildImportIndex(analyses),
  /** Resolves a supertype as written (`base.Club`, `models.Car`) to its class; built from `analyses` when absent. */
  classIndex: ClassIndex = buildClassIndex(analyses, importIndex),
): ClassGraph {
  // Index every class node we know about. Externally-referenced types
  // (no defining ClassInfo or interface export) become "external" nodes so
  // edges to them don't dangle.
  const nodeIndex = new Map<string /* classId */, ClassGraphNode>();
  // The parts of a type split across files are ONE node, at its representative.
  const splitRep = splitTypeRepresentatives(analyses, true);

  // A nested or function-local class is told apart by its owner path (`Left.Builder`), the one spelling for every
  // language; a top-level class keeps its name. The label (`name`) stays as the source writes it.
  const owners = new Map<string, OwnerIndex>();
  for (const a of analyses) owners.set(a.filePath, ownerIndex(a));
  /** The id symbol of each node id (`Left.Builder` for `File.java::Left.Builder`). */
  const symbolOfId = new Map<string, string>();

  function nodeIdFor(name: string, filePath: string, symbol: string = name): string {
    return `${splitRep.get(`${filePath}::${symbol}`) ?? filePath}::${symbol}`;
  }

  function ensureNode(name: string, filePath: string, isInterface: boolean, isExternal: boolean, isFile = false, symbol: string = name): string {
    const id = isFile ? `file::${filePath}` : nodeIdFor(name, filePath, symbol);
    if (!nodeIndex.has(id)) {
      symbolOfId.set(id, symbol);
      nodeIndex.set(id, {
        id, name, filePath: isFile ? filePath : splitRep.get(`${filePath}::${symbol}`) ?? filePath,
        isInterface, isExternal, isFile,
        inboundCount: 0, outboundCount: 0,
      });
    }
    return id;
  }

  function fileBasename(p: string): string {
    const slash = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
    return slash >= 0 ? p.slice(slash + 1) : p;
  }

  // Pass 1: register every locally-defined class/interface as a node.
  // Key on (filePath, className) so two classes with the same name in
  // different files remain distinct nodes.
  const localByName = new Map<string /* className */, string[] /* classIds */>();
  // Synthesized entity names per file, so pass 2 can drop the column-type
  // references they carry — otherwise those edges would re-create the node.
  const syntheticByFile = new Map<string /* filePath */, Set<string /* className */>>();
  for (const a of analyses) {
    for (const cls of a.classes ?? []) {
      // Synthesized tables (Delphi DFM dataset DML) are not declared types —
      // they'd add one node per file that queries the table, next to the real
      // class of the same name. The Data Model tab is where they belong.
      if (hasMarker(cls, SYNTHETIC_ENTITY)) {
        const names = syntheticByFile.get(a.filePath) ?? new Set<string>();
        names.add(cls.name);
        syntheticByFile.set(a.filePath, names);
        continue;
      }
      const isInterface = (cls.methods?.length ?? 0) === 0 && (cls.properties?.length ?? 0) > 0;
      const id = ensureNode(cls.name, a.filePath, isInterface, false, false, owners.get(a.filePath)!.classSymbol(cls.name, cls.line));
      // A split type's node is no interface if ANY part carries methods.
      if ((cls.methods?.length ?? 0) > 0) nodeIndex.get(id)!.isInterface = false;
      // Tag ORM entities so the Data Models view can distinguish DB-backed
      // entities (also shown in the ER diagram) from plain models/DTOs.
      if (hasMarker(cls, "entity")) {
        const node = nodeIndex.get(id);
        if (node) {
          node.isEntity = true;
          node.orm = ormOf(markersOf(cls));
        }
      }
      const arr = localByName.get(cls.name) ?? [];
      if (!arr.includes(id)) arr.push(id);
      localByName.set(cls.name, arr);
    }
    // Type-shape exports the language extractor didn't promote to ClassInfo.
    for (const exp of a.exports ?? []) {
      if (exp.kind !== "interface" && exp.kind !== "type" && exp.kind !== "enum") continue;
      const id = ensureNode(exp.name, a.filePath, exp.kind === "interface", false);
      const arr = localByName.get(exp.name) ?? [];
      if (!arr.includes(id)) arr.push(id);
      localByName.set(exp.name, arr);
    }
  }

  /** The node of the class a reference sits in: by its name and the line (two nested `Builder`s are told apart by the lines they span). */
  const sourceIdOf = (ref: TypeReference, a: FileAnalysis): string =>
    nodeIdFor(ref.sourceClass!, a.filePath, owners.get(a.filePath)!.classContaining(ref.sourceClass!, ref.sourceLine));
  /**
   * Of several same-file classes of one name, the one the source can see first: the longest owner path the two share
   * (a `Builder` beside the source under the same `Left`), then the shallowest, then the first declared. A file source
   * (no class) takes the top-level one.
   */
  const nearestNamesake = (ids: string[], sourceId: string): string => {
    const own = (symbolOfId.get(sourceId) ?? "").split(".");
    const shared = (id: string): number => {
      const parts = (symbolOfId.get(id) ?? "").split(".");
      let n = 0;
      while (n < parts.length - 1 && n < own.length - 1 && parts[n] === own[n]) n++;
      return n;
    };
    const depth = (id: string): number => (symbolOfId.get(id) ?? "").split(".").length;
    return ids.reduce((best, id) => (shared(id) > shared(best) || (shared(id) === shared(best) && depth(id) < depth(best)) ? id : best));
  };

  // Pass 2: aggregate edges. Each TypeReference contributes one edge tick
  // from its source (class OR file, when not inside a class) to the type
  // it references. Functional codebases (no classes) only form file→class
  // edges, which is exactly the signal a user wants for Vue/React/express.
  // (importIndex is shared from the caller — see the default param above.)
  const edgeMap = new Map<string /* "src→tgt" */, ClassGraphEdge>();
  const files = new Set(analyses.map((a) => a.filePath));
  const languageOf = new Map(analyses.map((a) => [a.filePath, a.language as string]));
  const analysisOf = new Map(analyses.map((a) => [a.filePath, a]));
  /** The file takes the name from a package or the standard library, by an import that names no project file. */
  const importedExternally = (file: string, name: string): boolean => {
    const source = importIndex.sourceFor(file, name);
    return !!source && !importIndex.localFor(file, name) && isExternalImportSource(file, source, (p) => files.has(p));
  };
  for (const a of analyses) {
    const synthetic = syntheticByFile.get(a.filePath);
    for (const ref of a.typeReferences ?? []) {
      // A synthesized table's columns reference SQL types (`varchar`, `date`).
      // Those edges would re-add the node pass 1 deliberately skipped, and the
      // SQL type nodes with them, so the reference is dropped whole.
      if (ref.sourceClass && synthetic?.has(ref.sourceClass)) continue;
      // Resolve the target FIRST so we know whether to draw an edge at all. A type written through its package
      // (`com.example.league.Fixtures.open()`) is that package's class, or a library's.
      const candidates = inWrittenPackage(ref, a, localByName.get(ref.typeName) ?? [], (id) => nodeIndex.get(id)?.filePath ?? "", analysisOf);
      let targetId: string;
      // A supertype the class index keys by its simple name (a nested `Outer::Inner` keeps the name match below).
      const inherits = !!ref.sourceClass && (ref.usageKind === "extends" || ref.usageKind === "implements")
        && bareSupertypeName(ref.rawType || ref.typeName) === ref.typeName;
      if (inherits && candidates.length > 0) {
        // No class of that name the file's language could name (a Python `models.Model` beside a Rust `Model`).
        const inSpace = candidates.some((id) => {
          const file = nodeIndex.get(id)?.filePath ?? "";
          return sameTypeSpace(a.filePath, a.language, file, languageOf.get(file) ?? "");
        });
        if (!inSpace || importedExternally(ref.sourceFile, ref.typeName)) {
          // `class Club(BaseModel)` on `from pydantic import BaseModel`: the package's, not a project namesake.
          targetId = ensureNode(ref.typeName, "", false, true);
        } else {
          // A supertype is the class its qualifier and imports name (`base.Club` on
          // `from league import base`, `import com.league.cup.Club`), as the linker
          // resolves it — never merely the first class of that name. Unresolved: no edge.
          const hit = classIndex.resolve(ref.sourceFile, ref.rawType || ref.typeName, a.classes.find((c) => c.name === ref.sourceClass && c.line === ref.sourceLine));
          const hitId = hit && hit.cls.name === ref.typeName ? nodeIdFor(hit.cls.name, hit.filePath, owners.get(hit.filePath)?.classSymbol(hit.cls.name, hit.cls.line)) : null;
          if (!hitId || !candidates.includes(hitId)) continue;
          targetId = hitId;
        }
      } else if (candidates.length === 0) {
        // Skip external types when the reference is from a file (not a class).
        // Otherwise the file-node space fills up with edges to fetch/Request/etc.
        if (!ref.sourceClass) continue;
        targetId = ensureNode(ref.typeName, "", false, true);
      } else if (candidates.length === 1 && !importedExternally(ref.sourceFile, ref.typeName)) {
        targetId = candidates[0]!;
      } else if (candidates.length === 1) {
        // `class Club(BaseModel)` on `from pydantic import BaseModel`: the package's, not a project namesake.
        if (!ref.sourceClass) continue;
        targetId = ensureNode(ref.typeName, "", false, true);
      } else {
        const importedFrom = importIndex.localFor(ref.sourceFile, ref.typeName);
        // The file an import names: its top-level class of that name, else the one it has (a nested one).
        const importedId = importedFrom ? nodeIdFor(ref.typeName, importedFrom) : null;
        const inImported = importedFrom ? candidates.filter((c) => nodeIndex.get(c)?.filePath === importedFrom || c.startsWith(`${importedFrom}::`)) : [];
        const fromImport = importedId && candidates.includes(importedId) ? importedId : inImported.length === 1 ? inImported[0]! : null;
        const sameFiles = candidates.filter((c) => c.startsWith(`${a.filePath}::`));
        targetId = fromImport ?? (sameFiles.length > 1 ? nearestNamesake(sameFiles, ref.sourceClass ? sourceIdOf(ref, a) : "") : sameFiles[0]) ?? candidates[0]!;
      }
      // Two objects of the target's file each declare one of this name: the one the reference means, as the linker reads it.
      const at = nodeIndex.get(targetId)?.filePath;
      const target = at ? analysisOf.get(at) : undefined;
      if (at && target && inSeveralScopes(target, ref.typeName)) {
        const header = inherits ? a.classes.find((c) => c.name === ref.sourceClass && c.line <= ref.sourceLine && ref.sourceLine <= c.endLine) : undefined;
        const twin = namedTwin(a, target, ref.sourceLine, pathTo(ref.rawType, ref.typeName), ref.typeName, header ? { header } : {});
        if (twin) targetId = nodeIdFor(twin.name, at, owners.get(at)!.classSymbol(twin.name, twin.line));
      }

      // Pick the source node — either the containing class, or (when the
      // reference is in top-level / module-scope code) a synthetic file node
      // so functional codebases still draw edges to their data models.
      let sourceId: string;
      if (ref.sourceClass) {
        sourceId = sourceIdOf(ref, a);
        if (!nodeIndex.has(sourceId)) {
          ensureNode(ref.sourceClass, a.filePath, false, false, false, symbolOfId.get(sourceId) ?? ref.sourceClass);
        }
      } else {
        sourceId = ensureNode(fileBasename(a.filePath), a.filePath, false, false, true);
      }

      // Self-edges add visual clutter and rarely communicate something useful.
      if (sourceId === targetId) continue;

      const key = `${sourceId}→${targetId}`;
      let edge = edgeMap.get(key);
      if (!edge) {
        edge = { source: sourceId, target: targetId, byKind: {}, total: 0, category: "function" };
        edgeMap.set(key, edge);
      }
      edge.byKind[ref.usageKind] = (edge.byKind[ref.usageKind] ?? 0) + 1;
      edge.total += 1;
    }
  }

  // Pass 3: assign dominant category + compute degree counts.
  for (const edge of edgeMap.values()) {
    edge.category = dominantCategory(edge.byKind);
    const src = nodeIndex.get(edge.source);
    const tgt = nodeIndex.get(edge.target);
    if (src) src.outboundCount += edge.total;
    if (tgt) tgt.inboundCount += edge.total;
  }

  // Drop unreferenced external nodes — they add noise without informing
  // anything. Local classes with zero degree stay (they appear in the graph
  // as isolated nodes so a user can still see them).
  for (const [id, node] of nodeIndex) {
    if (node.isExternal && node.inboundCount === 0 && node.outboundCount === 0) {
      nodeIndex.delete(id);
    }
  }

  return {
    nodes: [...nodeIndex.values()].sort((a, b) => byOrdinal(a.id, b.id)),
    edges: [...edgeMap.values()].sort((a, b) => byOrdinal(a.source, b.source) || byOrdinal(a.target, b.target)),
  };
}
