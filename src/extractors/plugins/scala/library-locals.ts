import type { FunctionInfo } from "../../../types/analysis.js";

/**
 * Locals no pass can type: a local `val x = <call>` the reader states only by its initializer call (`from`) is typed by
 * that call's declared result, which needs a declaration the project makes. Where the call's head is the standard
 * library's (`Files.createTempFile(…)` under `import java.nio.file.Files`, `name.substring(…)` on a `String`), no declaration
 * exists, so the local is dropped. Decided from the file's own text, so a cached file reads the same whatever else changed.
 */

/** Roots whose members the project cannot declare: an explicit import of one names the library's type. */
const STDLIB_ROOT = /^(?:java|javax|jdk|scala)$/;
/** Roots whose types hold no project value (`Optional[Club].get()` and `Try[Club].get()` do, so `scala` and generic types stay). */
const VALUE_FREE_ROOT = /^(?:java|javax|jdk)$/;
const BUILTIN_TYPE = /^(?:String|Int|Long|Short|Byte|Char|Boolean|Double|Float|Unit|BigInt|BigDecimal|Regex)$/;

/** The names the file's explicit imports bind, to the path each names; null where two imports bind one name to different paths. */
export function importedPaths(lines: readonly string[]): Map<string, string | null> {
  const bound = new Map<string, string | null>();
  const add = (name: string, path: string): void => {
    if (!name || name === "_" || name === "*") return;
    bound.set(name, bound.has(name) && bound.get(name) !== path ? null : path);
  };
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i]!.trim();
    if (!t.startsWith("import ")) continue;
    let text = t.slice(7).trim();
    const open = text.indexOf("{");
    if (open >= 0) {
      for (let j = i + 1; !text.includes("}") && j < lines.length && j <= i + 30; j++) text += ` ${lines[j]!.trim()}`;
      const close = text.indexOf("}");
      if (close < 0) continue;
      const prefix = text.slice(0, open).trim().replace(/\.$/, "");
      for (const part of text.slice(open + 1, close).split(",")) {
        const pair = part.trim().split(/\s*(?:=>|\bas\b)\s*/);
        if (pair[0]) add((pair[1] ?? pair[0]).trim(), `${prefix}.${pair[0].trim()}`);
      }
      continue;
    }
    for (const one of text.split(",")) {
      const words = one.trim().split(/\s+/);
      const path = words[0] ?? "";
      add(words.length >= 3 && (words[1] === "as" || words[1] === "=>") ? words[2]! : path.slice(path.lastIndexOf(".") + 1), path);
    }
  }
  return bound;
}

const rootOf = (path: string): string => path.slice(0, path.indexOf(".") < 0 ? path.length : path.indexOf("."));
const headOf = (from: string): string => /^[A-Za-z_]\w*/.exec(from)?.[0] ?? "";

/** Drops from the functions' `localTypes` the entries only an initializer call of a library head states. */
export function dropLibraryLocals(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  let imports: Map<string, string | null> | undefined;
  for (const fn of fns) {
    const locals = fn.localTypes;
    if (!locals || !locals.some((l) => !l.type && l.from && !l.awaited)) continue;
    imports ??= importedPaths(lines);
    const importedRoot = (name: string): string | null => {
      const path = imports!.get(name);
      return path ? rootOf(path) : null;
    };
    const kept = locals.filter((l) => {
      if (l.type || !l.from || l.awaited) return true;
      const head = headOf(l.from);
      if (/^[A-Z]/.test(head)) {
        const root = importedRoot(head);
        return !(root && STDLIB_ROOT.test(root));
      }
      // A name this function declares once with a written type and no other way: `str.substring(…)` on a `String`.
      const declared = [...fn.params.filter((p) => p.name === head).map((p) => (p.qualifier ? "" : p.type ?? "")), ...locals.filter((x) => x.name === head).map((x) => (x.type && !x.from ? x.type : ""))];
      if (declared.length !== 1 || !declared[0] || /[[(]|=>/.test(declared[0])) return true;
      const type = declared[0].trim();
      if (BUILTIN_TYPE.test(type)) return false;
      const root = /^[A-Za-z_]\w*$/.test(type) ? importedRoot(type) : rootOf(type) === type ? null : rootOf(type);
      return !(root && VALUE_FREE_ROOT.test(root));
    });
    if (kept.length === locals.length) continue;
    if (kept.length > 0) fn.localTypes = kept;
    else delete fn.localTypes;
  }
}
