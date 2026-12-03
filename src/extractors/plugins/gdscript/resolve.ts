/**
 * The script a `res://` (or relative) path of a GDScript import names, from the project's files alone. `res://` is the
 * folder of `project.godot`, which no plugin reads as a file: the path is tried from the importing file's folder
 * upward, the innermost folder first, so a project nested in a repository (or beside another) resolves in its own root.
 * Only a script is a module: a scene or a resource (`.tscn`, `.tres`) is `null`, and a path no file answers is `null`
 * (the engine's or an addon's own).
 */
export function resolveGdscriptImport(importingFile: string, source: string, _specifier: string | undefined, hasFile: (path: string) => boolean): string | null {
  if (!/\.gd$/.test(source)) return null;
  const dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : "";
  if (!source.startsWith("res://")) {
    const parts = (dir ? dir.split("/") : []).concat(source.split("/"));
    const out: string[] = [];
    for (const p of parts) {
      if (p === "..") out.pop();
      else if (p !== "." && p !== "") out.push(p);
    }
    const joined = out.join("/");
    return hasFile(joined) ? joined : null;
  }
  const rel = source.slice("res://".length).replace(/^\/+/, "");
  for (let d = dir; ; d = d.includes("/") ? d.slice(0, d.lastIndexOf("/")) : "") {
    const candidate = d ? `${d}/${rel}` : rel;
    if (hasFile(candidate)) return candidate;
    if (!d) return null;
  }
}
