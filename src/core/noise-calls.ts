import type { CallInfo, FileAnalysis } from "../types/analysis.js";
import { pluginFor } from "../extractors/registry.js";
import { ownValue } from "../extractors/shared/own-value.js";

/**
 * A bare call named like stdlib noise (`format(…)`, `open(…)`, `delete(…)`) stays on its function as
 * `CallInfo.noiseNamed`: per file nothing says whether the project declares a function of that name. This project-level
 * pass, run before the linker, settles it. A call stays when
 *  - a top-level function of its name is declared in the call's sub-project and language (a method needs a receiver, so
 *    only the enclosing type's own method counts, which extraction already settled) — in the call's own directory where
 *    the language's files share a scope by directory (Go's package) —, or an import brings the name into scope as a member
 *    of a type the sub-project declares (`ImportInfo.inScope`: Scala `import util.Fmt._` and a method `Fmt.format`), and
 *  - no class of the sub-project and language bears the name (`Bool("t")` beside a `Bool` type elsewhere: the linker
 *    would read the call as that type's construction) — except where files share a scope by directory: a function the
 *    call's own directory declares is the call's, the linker takes it before a type elsewhere (E-586) —, and
 *  - it does not sit on the line of a function of the same name in its file (a `def format` line read as a call).
 * A kept call loses the mark and links like any bare call, by the scopes the linker already reads (the file, the package
 * directory, an import). A call nothing declares is a library's or the language's and leaves the output.
 *
 * In memory only: a file's own JSON keeps what the file says. Returns how many calls were kept and dropped.
 */
export function dropUnseenNoiseCalls(analyses: readonly FileAnalysis[]): { kept: number; dropped: number } {
  const total = { kept: 0, dropped: 0 };
  const foldsCase = (a: FileAnalysis): boolean => pluginFor(a.language)?.caseInsensitiveNames === true;
  const nameOf = (a: FileAnalysis, name: string): string => (foldsCase(a) ? name.toLowerCase() : name);
  const projectKey = (a: FileAnalysis): string => `${a.language}\0${a.projectId ?? ""}`;
  const scopeKey = (a: FileAnalysis): string =>
    `${projectKey(a)}\0${pluginFor(a.language)?.directoryScope ? a.filePath.slice(0, a.filePath.lastIndexOf("/") + 1) : ""}`;

  // The names top-level functions declare per scope, and the class names per sub-project; built when the first marked
  // call asks.
  let functions: Map<string, Set<string>> | undefined;
  let classes: Map<string, Set<string>> | undefined;
  /** `projectKey` → type name → the names of its methods (a type declared twice holds both). */
  let members: Map<string, Map<string, Set<string>>> | undefined;
  const index = (): void => {
    functions = new Map();
    classes = new Map();
    members = new Map();
    const into = (map: Map<string, Set<string>>, key: string): Set<string> => {
      let names = map.get(key);
      if (!names) map.set(key, (names = new Set()));
      return names;
    };
    for (const a of analyses) {
      if (a.functions.length > 0) {
        const names = into(functions, scopeKey(a));
        for (const f of a.functions) names.add(nameOf(a, f.name));
      }
      if (a.classes.length > 0) {
        const names = into(classes, projectKey(a));
        let held = members!.get(projectKey(a));
        if (!held) members!.set(projectKey(a), (held = new Map()));
        for (const c of a.classes) {
          names.add(nameOf(a, c.name));
          let methods = held.get(c.name);
          if (!methods) held.set(c.name, (methods = new Set()));
          for (const m of c.methods) methods.add(nameOf(a, m.name));
        }
      }
    }
  };

  const settle = (a: FileAnalysis, calls: CallInfo[]): void => {
    if (!calls.some((c) => c.noiseNamed)) return;
    if (!functions) index();
    const declared = functions!.get(scopeKey(a));
    const types = pluginFor(a.language)?.directoryScope ? undefined : classes!.get(projectKey(a));
    // A call on the line a function of its name is declared on is the declaration read as a call (a `def format` line).
    const declaredAt = (name: string, line: number): boolean => a.functions.some((f) => f.line === line && nameOf(a, f.name) === name);
    // An import that brings the name in as a member of a type the sub-project declares.
    const heldBy = members!.get(projectKey(a));
    const importedMember = (name: string): boolean =>
      a.imports.some((imp) => {
        const scope = imp.inScope;
        if (!scope) return false;
        const exported = ownValue(imp.aliases, name) ?? name;
        if ((scope.names && !scope.names.includes(exported)) || scope.except?.includes(exported)) return false;
        return heldBy?.get(scope.module.split(/[./\\:]+/).pop() ?? scope.module)?.has(nameOf(a, exported)) === true;
      });
    // A name an import lists by name (`show format`, `import util.Fmt.format`) is that module's: a namesake function the
    // project declares elsewhere is not the call's, only a member of a project type the import names is.
    const listedByImport = (name: string): boolean =>
      a.imports.some((imp) => !imp.isNamespace && imp.inScope?.names?.includes(ownValue(imp.aliases, name) ?? name) === true);
    const kept = calls.filter((c) => {
      if (!c.noiseNamed) return true;
      const name = nameOf(a, c.name);
      const reached = listedByImport(c.name) ? importedMember(c.name) : declared?.has(name) || importedMember(c.name);
      if (!reached || types?.has(name) || declaredAt(name, c.line)) {
        total.dropped++;
        return false;
      }
      delete c.noiseNamed;
      total.kept++;
      return true;
    });
    calls.length = 0;
    calls.push(...kept);
  };

  for (const a of analyses) {
    for (const f of a.functions) settle(a, f.calls);
    for (const c of a.classes) for (const m of c.methods) settle(a, m.calls);
  }
  return total;
}
