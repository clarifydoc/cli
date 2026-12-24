import type { ClassInfo, FileAnalysis, TypeReference } from "../types/analysis.js";
import type { ImportIndex } from "./import-index.js";
import { packageAt } from "./class-evidence.js";
import { isExternalImportSource } from "./import-index.js";
import { sameTypeSpace } from "./typed-receivers.js";
import { declaresSchemaTypes } from "../extractors/registry.js";

/**
 * How the symbol linker knows that a type name a file writes is a library's although the project declares one of that
 * name:
 *
 * - `declared`: the file's own import takes it from a dependency a manifest of the repository declares, one not named
 *   after a package of the repository;
 * - `imported`: the import leads to another package and to no project file;
 * - `unseen`: every project class of the name is out of the file's sight (another package or namespace, a file no
 *   import reaches).
 */
export type LibraryNameReason = "declared" | "imported" | "unseen";

/**
 * The linker's answers for the type names the files' `typeReferences` write (`libraryTypeNamesOf`, symbol-linker.ts):
 * file → name as written (`writtenNames`: `Club`, `clubs.Club`) → reason. A name it does not hold is no library's as far
 * as the linker can tell. Plain data, so what runs after the linker asks the same question without holding its indexes.
 */
export type LibraryTypeNames = ReadonlyMap<string, ReadonlyMap<string, LibraryNameReason>>;

const PATH_CHAR = /[\w$.:\\]/;
const NAME_CHAR = /[\w$]/;
const PATH_SEPARATOR = /::|\\/g;

/**
 * Each way the reference writes its type: the bare name (`Club`, `Map<string, Club>`), or the name behind its qualifier
 * (`clubs.Club`, `\League\Model\Club`). The bare name alone where the written type does not spell it.
 */
export function writtenNames(ref: TypeReference): string[] {
  const { rawType, typeName } = ref;
  if (!rawType || rawType === typeName || !typeName) return [typeName];
  const out: string[] = [];
  for (let at = rawType.indexOf(typeName); at >= 0; at = rawType.indexOf(typeName, at + typeName.length)) {
    const end = at + typeName.length;
    if (end < rawType.length && NAME_CHAR.test(rawType[end]!) || at > 0 && NAME_CHAR.test(rawType[at - 1]!)) continue;
    let from = at;
    // A lone colon ends a name (`{ club:Club }`); a path is written with two.
    while (from > 0 && PATH_CHAR.test(rawType[from - 1]!) && (rawType[from - 1] !== ":" || rawType[from] === ":" || rawType[from - 2] === ":")) from--;
    out.push(rawType.slice(from, end).replace(/^\.+/, ""));
  }
  return out.length > 0 ? out : [typeName];
}

/**
 * Whether a file lies where a dotted path or a leading part of it says, two names at least (`Messages.Desk` →
 * `src/Messages/Desk.elm`). The known package names are one list over all languages, so a project module may be spelled
 * like another language's library (Delphi's `Messages`).
 */
function liesAtModule(filePath: string, path: string): boolean {
  const stem = `/${filePath.replace(/\.[^./]*$/, "")}`;
  const segments = path.split(".");
  for (let end = segments.length; end >= 2; end--) if (stem.endsWith(`/${segments.slice(0, end).join("/")}`)) return true;
  return false;
}

/** One file's declarations of a type name. */
interface Declared { classes: ClassInfo[]; extensionsOnly: boolean }

/**
 * The project declarations a type reference can mean, asked by the two readers of `typeReferences` that look a name up
 * by themselves (`buildClassGraph`, `aggregateTypeBlast`): none of the namesakes of a class the file takes from a
 * library. Each candidate is judged by who can tell:
 *
 * - a class of the file's own type space by the linker's answer (`names`), an exported enum or alias the linker holds no
 *   class for only by an import that binds the name. The file itself and the file its import leads to stay, unless they
 *   only extend the library's type in place (a Rust `impl`);
 * - every candidate, also one the linker does not judge (another language's type, a schema, a nested class), by an
 *   import of a known package or the standard library that leads to no project file, unless the candidate's own package
 *   lies on the imported path (a project living under `org.apache.`) or its file where the path says.
 *
 * Another language's type or a schema otherwise stays where nothing places the import: the name may be generated from it
 * (a protobuf message, a struct a binding generator exports). Under a declared dependency's import another language's
 * type is a namesake; beside a class of the file's own type space that is ruled out a schema is one too, and another
 * language's type also where no import names the type. A reference keeps all when one of the ways it writes the name is
 * no library's.
 */
export function libraryNamesakeFilter(analyses: readonly FileAnalysis[], importIndex: ImportIndex, names?: LibraryTypeNames) {
  const analysisOf = new Map(analyses.map((a) => [a.filePath, a]));
  const isFile = (path: string): boolean => analysisOf.has(path);
  const declaredIn = new Map<string, Map<string, Declared>>();
  const declared = (holder: FileAnalysis, name: string): Declared | undefined => {
    let byName = declaredIn.get(holder.filePath);
    if (!byName) {
      declaredIn.set(holder.filePath, (byName = new Map()));
      for (const cls of holder.classes) {
        const known = byName.get(cls.name);
        if (!known) byName.set(cls.name, { classes: [cls], extensionsOnly: !!cls.extension });
        else {
          known.classes.push(cls);
          known.extensionsOnly &&= !!cls.extension;
        }
      }
    }
    return byName.get(name);
  };
  /** The path of the known library type `written` names in the file, undefined where its import is none or resolves to a project file. */
  const knownLibraryPath = (file: string, written: string): string | undefined => {
    const [, head, rest] = /^([\w$]+)((?:\.[\w$]+)*)$/.exec(written) ?? [];
    const source = head && importIndex.sourceFor(file, head);
    return source && !importIndex.localFor(file, head) && isExternalImportSource(file, source, isFile) ? source + rest : undefined;
  };
  const answer = <T>(ref: TypeReference, one: (written: string) => T | undefined): T[] | undefined => {
    const out: T[] = [];
    for (const written of writtenNames(ref)) {
      const said = one(written);
      if (said === undefined) return undefined;
      out.push(said);
    }
    return out;
  };
  return <T>(ref: TypeReference, source: FileAnalysis, candidates: readonly T[], fileOf: (candidate: T) => string): readonly T[] => {
    if (candidates.length === 0) return candidates;
    const file = source.filePath;
    const known = names?.get(file);
    const reasons = known && answer(ref, (written) => known.get(written));
    const paths = answer(ref, (written) => knownLibraryPath(file, written))?.map((path) => path.replace(PATH_SEPARATOR, "."));
    if (!reasons && !paths) return candidates;
    const target = importIndex.localFor(file, ref.typeName);
    let classRuledOut = false;
    const isSchema = (c: T): boolean => declaresSchemaTypes(analysisOf.get(fileOf(c))?.language);
    const inSpace = (c: T): boolean => {
      const holder = analysisOf.get(fileOf(c));
      return !holder || !isSchema(c) && sameTypeSpace(file, source.language, holder.filePath, holder.language);
    };
    const kept = candidates.filter((c) => {
      const holder = analysisOf.get(fileOf(c));
      if (!holder) return true;
      const own = declared(holder, ref.typeName);
      if (paths) {
        const packages = own ? own.classes.map((cls) => cls.namespace ?? (packageAt(holder, cls.line) || (holder.declaredNamespace ?? ""))) : [packageAt(holder, undefined)];
        const onPath = packages.some((pkg) => pkg !== "" && paths.some((path) => `${path}.`.startsWith(`${pkg.replace(PATH_SEPARATOR, ".")}.`)));
        if (!onPath && !(inSpace(c) && paths.some((path) => liesAtModule(holder.filePath, path)))) return false;
      }
      if (!reasons || !inSpace(c)) return true;
      if ((holder.filePath === file || holder.filePath === target) && !own?.extensionsOnly) return true;
      if (!own && reasons.includes("unseen")) return true;
      classRuledOut = true;
      return false;
    });
    if (!reasons) return kept;
    const fromDependency = reasons.every((reason) => reason === "declared");
    const typeOut = fromDependency || classRuledOut && reasons.includes("unseen");
    const schemaOut = fromDependency && classRuledOut;
    return kept.filter((c) => inSpace(c) || !(isSchema(c) ? schemaOut : typeOut));
  };
}
