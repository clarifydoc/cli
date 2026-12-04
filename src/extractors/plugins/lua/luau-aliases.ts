import type { FileAnalysis, ImportInfo } from "../../../types/analysis.js";
import { luaCodeLines } from "./index.js";

/** `local Package = script.Parent.Parent` — a name bound to a place in the script tree, as many `.luau` modules open. */
const SCRIPT_ALIAS = /^local\s+([A-Za-z_]\w*)\s*=\s*script((?:\.Parent)*)\s*$/;
/** Any other top-level `local NAME = …`: it shadows an earlier binding of NAME. */
const OTHER_BINDING = /^local\s+([A-Za-z_]\w*)\s*=/;
/** `local Club = require(Package.Squad.Club)` / `require(Package.Squad.Club)`: the alias, then the path below it. */
const ALIAS_REQUIRE = /(?:local\s+([A-Za-z_]\w*)\s*=\s*)?require\s*\(\s*([A-Za-z_]\w*)((?:\.[A-Za-z_]\w*)+)\s*\)/g;

/**
 * Luau: `local Package = script.Parent.Parent` then `require(Package.Squad.Club)` is the module `Club` two
 * levels up, in `Squad` — the same module `require(script.Parent.Parent.Squad.Club)` names, which the import patterns
 * already read. A name bound to a place that is not `script` or its parents (a service, a table) names no file, and a
 * later top-level `local NAME = …` replaces an earlier binding of NAME. Code only (comments and long strings are
 * blanked); every require on a line counts; a line that already has an import is left to the import patterns.
 */
export function luauAliasRequires(analysis: FileAnalysis, lines: readonly string[]): void {
  if (!lines.some((l) => l.includes("script"))) return;
  const code = luaCodeLines(lines).map((l) => l.replace(/--.*$/, ""));
  const aliases = new Map<string, number>();
  for (const line of code) {
    if (!line.startsWith("local ")) continue;
    const m = SCRIPT_ALIAS.exec(line.trimEnd());
    if (m) aliases.set(m[1]!, m[2]!.split(".Parent").length - 1);
    else {
      const other = OTHER_BINDING.exec(line);
      if (other) aliases.delete(other[1]!);
    }
  }
  if (aliases.size === 0) return;
  const have = new Set(analysis.imports.map((i) => i.line));
  for (let i = 0; i < code.length; i++) {
    const line = code[i]!;
    if (!line.includes("require") || have.has(i + 1)) continue;
    for (const m of line.matchAll(ALIAS_REQUIRE)) {
      const parents = aliases.get(m[2]!);
      if (parents === undefined || parents < 1) continue;
      const path = m[3]!.slice(1).replace(/\./g, "/");
      const imp: ImportInfo = {
        source: `${parents > 1 ? "../".repeat(parents - 1) : "./"}${path}`,
        specifiers: [m[1] ?? path.split("/").pop()!],
        isDefault: false,
        isNamespace: true,
        isType: false,
        line: i + 1,
      };
      analysis.imports.push(imp);
    }
  }
}
