import type { ClassInfo, FileAnalysis, Language } from "../types/analysis.js";
import type { ManifestHooks } from "../types/plugin-facts.js";
import { factsFor } from "./plugin-facts.js";
import { classTypeParameters } from "./fanout-overloads.js";
import type { ImportDirectoryResolver } from "./import-directories.js";

/** A method's parameter and result types as written, one entry per parameter (`null` where unstated), with where they are written. */
export interface MethodSignature {
  params: (string | null)[];
  result: string | null;
  /** The file writing them: whose package a bare name belongs to and whose imports a qualifier names. */
  file: string;
  /** The type parameters in scope there: a name that is one is no type of the package. */
  typeParameters: readonly string[];
}

export function signatureOf(m: ClassInfo["methods"][number], cls: ClassInfo, file: string): MethodSignature {
  return {
    params: m.params.map((p) => p.type), result: m.returnType, file,
    typeParameters: [...classTypeParameters(cls), ...(m.typeParameterNames ?? [])],
  };
}

type StructuralHooks = NonNullable<ManifestHooks["structuralMatch"]>;

/** Whether a structural implementation's signature may be the one its interface demands (`structuralSignatures`). */
export type SignaturesCompatible = (match: StructuralHooks, want: MethodSignature, have: MethodSignature | undefined) => boolean;

const dirOf = (file: string): string => file.slice(0, Math.max(file.lastIndexOf("/"), 0));

/**
 * Compares the signatures of a structural interface's method and of a type's method of the name: equal wherever both sides
 * state a type, unknown on either side deciding nothing.
 *
 * One key (`StructuralMatch.typeKey`) drops the package qualifiers, so a name both sides write is one type only where both
 * mean one package's (`StructuralMatch.typeNames`): `*Order` in `garage/pb` and `*Order` in a copy of that package,
 * `showroom/pb`, are two types, and a method over the one implements no method over the other. A package is a directory. A
 * bare name is the type its own package declares, or a package whose members the file has in scope (`ImportInfo.inScope`);
 * one behind a qualifier is the type the imported directory declares. Everything else says nothing: a name the package does
 * not declare (a basic type, generated code the scan does not hold), a type parameter, a name some file of the package
 * declares as an alias (`type Order = pb.Order` is the other package's type), an import that names no directory of the scan
 * or one of two (a copy of its module in each of two folders).
 */
export function structuralSignatures(analyses: readonly FileAnalysis[], importDirectory?: ImportDirectoryResolver): SignaturesCompatible {
  /** The files of the languages whose signatures name the types they mention (`StructuralMatch.typeNames`). */
  const at = new Map<string, FileAnalysis>();
  /** Directory → each type name it declares: false for one some file of it declares as an alias. */
  const declared = new Map<string, Map<string, boolean>>();
  for (const a of analyses) {
    if (!factsFor(a.language as Language)?.structuralMatch?.namesTypes) continue;
    at.set(a.filePath, a);
    const dir = dirOf(a.filePath);
    const names = declared.get(dir) ?? declared.set(dir, new Map()).get(dir)!;
    for (const cls of a.classes) if (!names.has(cls.name)) names.set(cls.name, true);
    for (const alias of a.typeAliases ?? []) names.set(alias.name, false);
  }

  /** The directory whose package declares the type a signature names; undefined where nothing says so. */
  const ownerOf = (sig: MethodSignature, name: string, qualifier: string | undefined): string | undefined => {
    const a = at.get(sig.file);
    if (!a || (qualifier === undefined && sig.typeParameters.includes(name))) return undefined;
    const declaredIn = (dir: string): string | undefined => (declared.get(dir)?.get(name) ? dir : undefined);
    for (const imp of a.imports) {
      if (qualifier === undefined ? !imp.inScope : imp.inScope || !imp.specifiers.includes(qualifier)) continue;
      const dir = importDirectory?.certain(imp.source, sig.file);
      // A package the scan does not hold may declare the name too.
      if (typeof dir !== "string") return undefined;
      if (qualifier !== undefined || declaredIn(dir)) return declaredIn(dir);
    }
    return qualifier === undefined ? declaredIn(dirOf(sig.file)) : undefined;
  };
  /** The declaring directory of each type a written type names, in order, read once per signature. */
  const owners = new WeakMap<MethodSignature, Map<string, (string | undefined)[]>>();
  const ownersOf = (match: StructuralHooks, sig: MethodSignature, type: string): (string | undefined)[] => {
    const read = owners.get(sig) ?? owners.set(sig, new Map()).get(sig)!;
    let out = read.get(type);
    if (!out) read.set(type, (out = match.typeNames!(type).map((t) => ownerOf(sig, t.name, t.qualifier))));
    return out;
  };

  return (match: StructuralHooks, want, have) => {
    if (!have) return true;
    const differs = (a: string | null, b: string | null, result = false): boolean => {
      const x = match.typeKey(a, result), y = match.typeKey(b, result);
      if (x === null || y === null) return false;
      if (x !== y) return true;
      if (!at.has(want.file) || dirOf(want.file) === dirOf(have.file)) return false;
      const [wanted, had] = [ownersOf(match, want, a!), ownersOf(match, have, b!)];
      return wanted.length === had.length && wanted.some((dir, i) => dir !== undefined && had[i] !== undefined && dir !== had[i]);
    };
    if (want.params.some((t, i) => differs(t, have.params[i] ?? null))) return false;
    return !differs(want.result, have.result, true);
  };
}
