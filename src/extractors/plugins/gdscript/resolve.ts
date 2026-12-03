import { posix } from "node:path";
import { ancestorDirs } from "../shared/path-utils.js";

/**
 * The script a `res://` (or relative) path of a GDScript import names, from the project's files alone. `res://` is the
 * folder of `project.godot`, which no plugin reads as a file: the path is tried from the importing file's folder
 * upward, the innermost folder first, so a project nested in a repository (or beside another) resolves in its own root.
 * Only a script is a module: a scene or a resource (`.tscn`, `.tres`) is `null`, and a path no file answers is `null`
 * (the engine's or an addon's own).
 */
export function resolveGdscriptImport(importingFile: string, source: string, _specifier: string | undefined, hasFile: (path: string) => boolean): string | null {
  if (!/\.gd$/.test(source)) return null;
  if (!source.startsWith("res://")) {
    const dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
    // A `..` above the root is dropped, as the folder walk below stops at the root.
    const joined = posix.normalize(posix.join(dir, source)).replace(/^(?:\.\.\/)+/, "");
    return hasFile(joined) ? joined : null;
  }
  const rel = source.slice("res://".length).replace(/^\/+/, "");
  for (const d of ancestorDirs(importingFile)) {
    const candidate = d ? `${d}/${rel}` : rel;
    if (hasFile(candidate)) return candidate;
  }
  return null;
}
