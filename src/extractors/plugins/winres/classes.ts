import type { ClassInfo, FileAnalysis } from "../../../types/analysis.js";
import type { Includes } from "./includes.js";

/** A C++ class where it is declared. */
export interface ClassRef {
  file: FileAnalysis;
  cls: ClassInfo;
}

/** A method, and the class part it stands in: the declaration, or the bodies another file holds. */
export interface MethodRef extends ClassRef {
  method: ClassInfo["methods"][number];
}

/** The classes of the C++ files around the scripts. */
export interface Classes {
  /** The class a name means in a file, `inside` a class: one the file itself or a header it includes declares. Two are none. */
  named(name: string, from: FileAnalysis, inside?: string | null): ClassRef | null;
  /** The class the part of a file (`Club::open() {…}`) belongs to. */
  owning(owner: string, file: FileAnalysis): ClassRef | null;
  /** The class and those it derives from, the nearest first; one that no file declares ends the way. */
  chain(of: ClassRef): ClassRef[];
  /** It is the other class, or derives from it. */
  isA(of: ClassRef, base: ClassRef): boolean;
  /** The names of the bases no file declares: a library's. */
  outerBases(of: ClassRef): string[];
  /** The class's own methods of a name, declared or defined, with those of its other files. */
  own(of: ClassRef, name: string): MethodRef[];
  /** Every part of the class: its declaration, and the files that hold bodies of it. */
  parts(of: ClassRef): ClassRef[];
  /** The class of a field, its own or a base's. */
  ofField(of: ClassRef, field: string): ClassRef | null;
  /** The class a written type names, through a pointer that owns it. */
  ofType(type: string, from: FileAnalysis, inside?: string | null): ClassRef | null;
}

const OWNING_POINTER = /^(?:\w+::)*(?:unique_ptr|shared_ptr|CAutoPtr)\s*<\s*(?:class\s+)?([\w:]+)\s*>$/;
/** The name without what it belongs to: `open` of `club.open` and of `League::Club::open`. */
export const lastOf = (name: string): string => name.split(/\W+/).at(-1)!;

export function readClasses(cFiles: readonly FileAnalysis[], includes: Includes): Classes {
  const declared = new Map<string, ClassRef[]>();
  const bodies = new Map<string, ClassRef[]>();
  for (const file of cFiles) {
    for (const cls of file.classes) {
      const into = cls.extension ? bodies : declared;
      const list = into.get(cls.name);
      if (list) list.push({ file, cls });
      else into.set(cls.name, [{ file, cls }]);
    }
  }
  const lookUp = (name: string, from: FileAnalysis): ClassRef | null => {
    const all = declared.get(name);
    if (!all) return null;
    const own = all.find((c) => c.file === from);
    if (own) return own;
    const seen = includes.of(from);
    const reached = all.filter((c) => seen.has(c.file));
    // One of a file declared twice (an arm of an `#if` each) is one.
    return new Set(reached.map((c) => c.file)).size === 1 ? reached[0]! : null;
  };
  const named: Classes["named"] = (name, from, inside) => {
    for (let scope = inside ?? ""; scope; scope = scope.slice(0, Math.max(0, scope.lastIndexOf("::")))) {
      const nested = lookUp(`${scope}::${name}`, from);
      if (nested) return nested;
    }
    // `league::LineupBox` is filed without its namespace.
    for (let rest = name; ; rest = rest.slice(rest.indexOf("::") + 2)) {
      const hit = lookUp(rest, from);
      if (hit || !rest.includes("::")) return hit;
    }
  };
  const owning: Classes["owning"] = (owner, file) => lookUp(owner, file) ?? bodies.get(owner)?.find((c) => c.file === file) ?? null;
  const ofType: Classes["ofType"] = (type, from, inside) => {
    const name = OWNING_POINTER.exec(type)?.[1] ?? type.replace(/\b(?:const|volatile|class|struct)\b|[*&\s]+/g, "");
    return /^\w+(?:::\w+)*$/.test(name) ? named(name, from, inside) : null;
  };
  const basesOf = ({ cls }: ClassRef): string[] => [cls.extends, ...cls.implements].filter((b) => b !== null);
  const walked = new Map<ClassInfo, { chain: ClassRef[]; outer: string[] }>();
  const walk = (of: ClassRef): { chain: ClassRef[]; outer: string[] } => {
    const known = walked.get(of.cls);
    if (known) return known;
    const chain = [of];
    const outer: string[] = [];
    const seen = new Set([of.cls]);
    for (const c of chain) {
      for (const base of basesOf(c)) {
        const hit = named(base, c.file, c.cls.name);
        if (!hit) outer.push(lastOf(base));
        else if (!seen.has(hit.cls)) {
          seen.add(hit.cls);
          chain.push(hit);
        }
      }
    }
    walked.set(of.cls, { chain, outer });
    return { chain, outer };
  };
  const joined = new Map<ClassInfo, ClassRef[]>();
  const parts: Classes["parts"] = (of) => {
    let known = joined.get(of.cls);
    if (!known) joined.set(of.cls, (known = [of, ...(bodies.get(of.cls.name) ?? []).filter((b) => b.cls !== of.cls && owning(b.cls.name, b.file)?.cls === of.cls)]));
    return known;
  };
  return {
    named,
    owning,
    ofType,
    parts,
    chain: (of) => walk(of).chain,
    isA: (of, base) => walk(of).chain.some((c) => c.cls === base.cls),
    outerBases: (of) => walk(of).outer,
    own: (of, name) => parts(of).flatMap((p) => p.cls.methods.filter((m) => m.name === name).map((method) => ({ ...p, method }))),
    ofField(of, field) {
      for (const c of walk(of).chain) {
        const type = c.cls.properties.find((p) => p.name === field)?.type;
        if (type) return ofType(type, c.file, c.cls.name);
      }
      return null;
    },
  };
}
