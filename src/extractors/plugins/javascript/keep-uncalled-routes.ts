import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";

const leafOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1);

/**
 * `require("./routes/clubs")(app)` and `export default function clubRoutes(app)`
 * invoke the module itself; nothing in the scan names `clubRoutes`. The module's
 * default / `module.exports` function is that entry, so its routes stay.
 */
export function jsKeepUncalledRoutes(fn: FunctionInfo, file: FileAnalysis): boolean {
  const leaf = leafOf(fn.name);
  for (const e of file.exports) {
    if (e.kind !== "default") continue;
    if (e.sourceName === leaf || e.sourceName === fn.name) return true;
    if (leaf === "default") return true;
  }
  return false;
}
