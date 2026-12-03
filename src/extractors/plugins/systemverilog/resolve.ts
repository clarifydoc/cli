import { ancestorDirs } from "../shared/path-utils.js";
import type { ImportResolveContext } from "../../../types/language-plugin.js";

/**
 * The file a SystemVerilog import names. `` `include "axi/assign.svh" `` is searched from the importing file's folder
 * upward, each folder and its `include/` beside it, then (the include path being a tool option, not a file fact) by a
 * path suffix: one file ends with it, else none. `import door_pkg::*;` names a package: the one file that declares it.
 */
export function resolveSystemVerilogImport(importingFile: string, source: string, _specifier: string | undefined, ctx: ImportResolveContext): string | null {
  if (/\.(?:svh|vh|sv|v)$/.test(source) || source.includes("/")) {
    const clean = source.replace(/^\.\//, "");
    for (const d of ancestorDirs(importingFile)) {
      for (const base of [d, d ? `${d}/include` : "include"]) {
        const candidate = base ? `${base}/${clean}` : clean;
        if (ctx.files.has(candidate)) return candidate;
      }
    }
    const tails = [...ctx.files].filter((f) => f === clean || f.endsWith(`/${clean}`));
    return tails.length === 1 ? tails[0]! : null;
  }
  const declaring = ctx.declaredBy?.(source) ?? [];
  return declaring.length === 1 ? declaring[0]! : null;
}
