import type { ImportResolveContext } from "../../../types/language-plugin.js";

/**
 * The project file a Ruby `require "league/club"` (or an `autoload :Club,
 * "league/club"`) loads: Ruby looks the path up on its load path and loads
 * `league/club.rb` — never a directory, so `require "league"` beside both
 * `lib/league.rb` and `lib/league/` is the file. Tried beside the requiring
 * file, then under each enclosing directory and its `lib/` (the load path a
 * gem or Rails app sets up), nearest first, then as the one file whose path
 * ends that way. Null when no project file answers (a gem, the standard
 * library). A relative path is the file beside the requiring one (`require_relative "../x"`), else, for the `./x` a
 * `require` reads from the working directory, the one under the nearest enclosing directory. Leaf code.
 */
export function resolveRubyRequire(importingFile: string, source: string, _specifier: string | undefined, ctx: ImportResolveContext): string | null {
  if (source.startsWith("/") || !/^[\w./-]+$/.test(source)) return null;
  const relative = source.startsWith(".");
  const path = `${source.replace(/\.rb$/, "").replace(/^\.\//, "")}.rb`;
  const join = (dir: string, rel: string) => (dir ? `${dir}/${rel}` : rel);
  if (path.startsWith("../")) return parentFile(importingFile, path, ctx.files);
  for (let dir = importingFile.includes("/") ? importingFile.slice(0, importingFile.lastIndexOf("/")) : ""; ; dir = dir.slice(0, Math.max(0, dir.lastIndexOf("/")))) {
    for (const candidate of relative ? [join(dir, path)] : [join(dir, path), join(dir, `lib/${path}`)]) {
      if (candidate !== importingFile && ctx.files.has(candidate)) return candidate;
    }
    if (!dir) break;
  }
  if (relative) return null;
  let only: string | null = null;
  for (const file of filesNamed(ctx.files, path.slice(path.lastIndexOf("/") + 1))) {
    if (!file.endsWith(`/${path}`) || file === importingFile) continue;
    if (only) return null;
    only = file;
  }
  return only;
}

/** The file `path` (`../support/kit.rb`) names from the directory of `importingFile`; null where it leaves the project or no file is there. */
function parentFile(importingFile: string, path: string, files: ReadonlySet<string>): string | null {
  const dirs = importingFile.split("/").slice(0, -1);
  let rest = path;
  for (; rest.startsWith("../"); rest = rest.slice(3)) if (dirs.pop() === undefined) return null;
  const file = [...dirs, rest].join("/");
  return file !== importingFile && files.has(file) ? file : null;
}

/** The analyzed files by file name, per file set: a `require` no directory answers (`rails_helper` in every spec) asked of every file again. */
const byFileName = new WeakMap<ReadonlySet<string>, Map<string, string[]>>();

/** The files called `name`, in the set's order. */
function filesNamed(files: ReadonlySet<string>, name: string): readonly string[] {
  let index = byFileName.get(files);
  if (!index) {
    index = new Map();
    for (const file of files) {
      const base = file.slice(file.lastIndexOf("/") + 1);
      const named = index.get(base);
      if (named) named.push(file);
      else index.set(base, [file]);
    }
    byFileName.set(files, index);
  }
  return index.get(name) ?? [];
}
