import type { ClassInfo, FileAnalysis } from "../types/analysis.js";

/**
 * Out-of-line definitions written through a namespace their file never opens
 * (`void Away::Club::play() {` in a source file that only includes the header
 * declaring `namespace Away { class Club … }`). The file alone cannot tell a
 * namespace from an enclosing class there, so its plugin names the part
 * `Away::Club`; once every file is read, a part no class of that path is
 * declared for, whose leading names are the namespace of exactly one declared
 * class of the remaining name, becomes that class's part: `Club` of namespace
 * `Away`. A class nested in a class (`Outer::Inner`) is declared under its path
 * and keeps it. A part written with no qualifier at all (`void Club::sign() {` after `using namespace league;`)
 * joins the class of that name a header it includes (or is paired with by file name) declares in a namespace the
 * file opens, when that is exactly one namespace: the file states none, so it would otherwise count as a second,
 * namespace-less class. Idempotent; mutates the analyses in memory.
 */
export function placeNamespacedParts(analyses: readonly FileAnalysis[]): number {
  // Declared classes by language + name → the namespaces declaring one ("" for none).
  const declared = new Map<string, Set<string>>();
  // The files declaring a namespaced class, by language + name, with the namespace each declares it in.
  const declarers = new Map<string, Array<{ file: string; namespace: string }>>();
  let namespaced = false;
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (cls.namespace) namespaced = true;
      if (cls.extension) continue;
      const key = `${a.language}\0${cls.name}`;
      (declared.get(key) ?? declared.set(key, new Set()).get(key)!).add(cls.namespace ?? "");
      if (cls.namespace) (declarers.get(key) ?? declarers.set(key, []).get(key)!).push({ file: a.filePath, namespace: cls.namespace });
    }
  }
  if (!namespaced) return 0;
  let moved = 0;
  for (const a of analyses) {
    for (const cls of a.classes) {
      if (cls.extension && !cls.name.includes("::") && !cls.namespace) {
        const ns = bareExtensionNamespace(a, cls, declarers.get(`${a.language}\0${cls.name}`), declared.get(`${a.language}\0${cls.name}`));
        if (ns) {
          cls.namespace = ns;
          moved++;
        }
        continue;
      }
      if (!cls.extension || !cls.name.includes("::") || declared.has(`${a.language}\0${cls.name}`)) continue;
      const place = namespacePlacement(cls, (name) => declared.get(`${a.language}\0${name}`));
      if (!place) continue;
      cls.name = place.name;
      cls.namespace = place.namespace;
      moved++;
    }
  }
  return moved;
}

function namespacePlacement(
  cls: ClassInfo,
  namespacesOf: (name: string) => ReadonlySet<string> | undefined,
): { name: string; namespace: string } | null {
  const segments = cls.name.split("::");
  // The shortest qualifier first: `A::B::Club` is `Club` of `A::B` before it is `B::Club` of `A`.
  for (let k = segments.length - 1; k >= 1; k--) {
    const name = segments.slice(k).join("::");
    const written = segments.slice(0, k).join("::");
    const spaces = namespacesOf(name);
    if (!spaces) continue;
    // Written inside a namespace of its own (`namespace League { void Away::Club::play() {} }`) the path is
    // relative to it; else it names the namespace from the top.
    const candidates = [cls.namespace ? `${cls.namespace}::${written}` : null, written].filter((n): n is string => !!n);
    const hit = candidates.find((n) => spaces.has(n));
    if (hit) return { name, namespace: hit };
  }
  return null;
}

/** The file's name without directory or extension (`src/orm/Club.cc` → `Club`). */
function fileStem(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * The one namespace an unqualified part belongs to: where every declaration of the class sits in a namespace (none
 * at top level), a declaring file is included by the part's file or shares its name, and the file opens that
 * namespace (`using namespace league;`, or `using league::Club;` naming the class itself).
 */
function bareExtensionNamespace(
  a: FileAnalysis,
  cls: ClassInfo,
  declarers: ReadonlyArray<{ file: string; namespace: string }> | undefined,
  spaces: ReadonlySet<string> | undefined,
): string | null {
  if (!declarers || spaces?.has("")) return null;
  const opened = new Set<string>();
  const stems = new Set<string>([fileStem(a.filePath)]);
  for (const imp of a.imports) {
    if (imp.includeStem) stems.add(imp.includeStem);
    else {
      opened.add(imp.source);
      if (imp.source.endsWith(`::${cls.name}`)) opened.add(imp.source.slice(0, -cls.name.length - 2));
    }
  }
  const hits = new Set<string>();
  for (const d of declarers) if (opened.has(d.namespace) && stems.has(fileStem(d.file))) hits.add(d.namespace);
  return hits.size === 1 ? [...hits][0]! : null;
}
