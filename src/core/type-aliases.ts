import type { FileAnalysis, Language } from "../types/analysis.js";
import { receiverTypeCandidates, receiverTypeName } from "../extractors/shared/type-parser.js";
import { resolveTarget } from "../extractors/shared/link-scoring.js";
import { sameTypeSpace } from "./typed-receivers.js";

/**
 * Type aliases followed for receivers: a field, parameter or local declared
 * with an alias (`type Repo = ClubRepository`, `using Repo = League.ClubRepository;`)
 * is typed by what the alias stands for, so `repo.save()` reaches
 * `ClubRepository.save` as it does when the class is named.
 */

export interface AliasDef {
  file: string;
  /** Names the type only inside `file`. */
  fileScoped?: boolean;
  /** The aliased type, normalized the way a declared type is (`receiverTypeName`). */
  target: string;
  /** The alias's type as written (`squad.Lineup[Kind]`), where the package qualifier is still on it. */
  written?: string;
  /** The same with the pointer or reference the alias is of (`TypeAliasInfo.written`). */
  whole?: string;
}

export interface TypeAliasIndex {
  byName: Map<string, AliasDef[]>;
  /** Aliases that state SEVERAL types (`type Either = Club | Player`): `target` is the union text as written. */
  unions: Map<string, AliasDef[]>;
  languageOf: (file: string) => string;
  projectOf: (file: string) => string | undefined;
  analysisOf: (file: string) => FileAnalysis | undefined;
  filePathMap: Map<string, string>;
}

/** Every alias the analyses declare, by name (a union of named types in `unions`); null when none does. */
export function buildTypeAliasIndex(analyses: readonly FileAnalysis[], filePathMap: Map<string, string>): TypeAliasIndex | null {
  const byName = new Map<string, AliasDef[]>();
  const unions = new Map<string, AliasDef[]>();
  for (const a of analyses) {
    for (const alias of a.typeAliases ?? []) {
      const def = (target: string): AliasDef => ({ file: a.filePath, target, ...(alias.fileScoped ? { fileScoped: true } : {}) });
      const target = receiverTypeName(alias.type, a.language as Language);
      if (!target && receiverTypeCandidates(alias.type, a.language as Language)) appendTo(unions, alias.name, def(alias.type));
      else if (target && target !== alias.name) appendTo(byName, alias.name, { ...def(target), written: alias.type, whole: alias.written ?? alias.type });
    }
  }
  return finishIndex(analyses, filePathMap, byName, unions);
}

/**
 * The collection types the analyses declare (`FileAnalysis.collectionTypes`: Go `type Clubs []*Club`), each standing
 * for its type as written, indexed like aliases so `followTypeAlias` reads one from a file as it reads an alias.
 */
export function buildCollectionTypeIndex(analyses: readonly FileAnalysis[], filePathMap: Map<string, string>): TypeAliasIndex | null {
  const byName = new Map<string, AliasDef[]>();
  for (const a of analyses) {
    for (const c of a.collectionTypes ?? []) {
      const target = c.type.trim();
      if (target && target !== c.name) appendTo(byName, c.name, { file: a.filePath, target, ...(c.fileScoped ? { fileScoped: true } : {}) });
    }
  }
  return finishIndex(analyses, filePathMap, byName, new Map());
}

function appendTo(map: Map<string, AliasDef[]>, name: string, def: AliasDef): void {
  const list = map.get(name);
  if (list) list.push(def);
  else map.set(name, [def]);
}

function finishIndex(analyses: readonly FileAnalysis[], filePathMap: Map<string, string>, byName: Map<string, AliasDef[]>, unions: Map<string, AliasDef[]>): TypeAliasIndex | null {
  if (byName.size === 0 && unions.size === 0) return null;
  const files = new Map(analyses.map((a) => [a.filePath, a]));
  return {
    byName,
    unions,
    languageOf: (f) => files.get(f)?.language ?? "",
    projectOf: (f) => files.get(f)?.projectId,
    analysisOf: (f) => files.get(f),
    filePathMap,
  };
}

/** Longest alias chain followed (`type A = B; type B = Club`). */
const MAX_ALIAS_HOPS = 4;

/**
 * The type `typeName` stands for as seen from `sourceFile`: the alias the file
 * declares itself, else the one an import of that name leads to, else — when
 * no class of the name is in the file's type space (`isClass`) — the one alias
 * of the name in the caller's sub-project, or in its type space. Followed
 * through further aliases; the name itself when it is no alias.
 */
export function followTypeAlias(
  index: TypeAliasIndex | null,
  typeName: string,
  sourceFile: string,
  isClass: (name: string, nearFile: string) => boolean,
  /** Set to the file and written type of the last alias followed: that file's imports give the written target its qualifier. `steps`: takes the written type of each alias on the way. */
  via?: { file?: string; written?: string; steps?: string[] },
): string {
  if (!index) return typeName;
  let name = typeName;
  let near = sourceFile;
  const seen = new Set<string>();
  for (let hop = 0; hop < MAX_ALIAS_HOPS; hop++) {
    const defs = index.byName.get(name);
    if (!defs || seen.has(name)) return name;
    seen.add(name);
    const lang = index.languageOf(near);
    const inSpace = defs.filter((d) => (!d.fileScoped || d.file === near) && sameTypeSpace(near, lang, d.file, index.languageOf(d.file)));
    const def = pickAlias(index, inSpace, name, near, isClass);
    if (!def) return name;
    name = def.target;
    near = def.file;
    if (via) {
      via.file = near;
      via.written = def.written;
      if (def.whole !== undefined) via.steps?.push(def.whole);
    }
  }
  return name;
}

/**
 * The union text `typeName` stands for as seen from `sourceFile` (`type Either = Club | Player`), with the file
 * that declares it — the file its member names are read from. Null when the name is no union alias there, or
 * when a class of that name is the nearer meaning (the same pick as {@link followTypeAlias}).
 */
export function followUnionAlias(
  index: TypeAliasIndex | null,
  typeName: string,
  sourceFile: string,
  isClass: (name: string, nearFile: string) => boolean,
): { text: string; file: string } | null {
  const defs = index?.unions.get(typeName);
  if (!index || !defs) return null;
  const lang = index.languageOf(sourceFile);
  const inSpace = defs.filter((d) => (!d.fileScoped || d.file === sourceFile) && sameTypeSpace(sourceFile, lang, d.file, index.languageOf(d.file)));
  // A same-named single-type alias is a different answer: two meanings of one name join nothing.
  if (index.byName.has(typeName) && inSpace.length > 0) return null;
  const def = pickAlias(index, inSpace, typeName, sourceFile, isClass);
  return def ? { text: def.target, file: def.file } : null;
}

function pickAlias(
  index: TypeAliasIndex,
  defs: AliasDef[],
  name: string,
  near: string,
  isClass: (name: string, nearFile: string) => boolean,
): AliasDef | null {
  if (defs.length === 0) return null;
  const own = defs.find((d) => d.file === near);
  if (own) return own;
  const source = index.analysisOf(near);
  for (const imp of source?.imports ?? []) {
    if (!imp.specifiers.includes(name)) continue;
    const f = resolveTarget(imp.source, near, index.filePathMap);
    const hit = f ? defs.find((d) => d.file === f) : undefined;
    if (hit) return hit;
  }
  // A class of that name is what the name means wherever no alias is stated nearer.
  if (isClass(name, near)) return null;
  const project = index.projectOf(near);
  const sameProject = defs.filter((d) => index.projectOf(d.file) === project);
  const pool = sameProject.length > 0 ? sameProject : defs;
  // Several declarations agreeing on the type are one answer.
  return new Set(pool.map((d) => d.target)).size === 1 ? pool[0]! : null;
}
