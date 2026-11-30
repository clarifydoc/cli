import type { ClassInfo, ImportInfo } from "../../../types/analysis.js";
import { elixirAliases } from "./member-effects.js";

const USE_RE = /^\s*use\s+([A-Z][\w.]*)/;

/**
 * What `use` means to a module, as two per-file facts the linker joins (core never reads Elixir):
 *
 * - each `use Some.Module` at a module's own level is a mixin of that module (`ClassInfo.mixins`, kind `include`,
 *   `injectedOnly`), named whole through the file's `alias` lines. A `use` inside a `__using__` quote belongs to the
 *   modules that use this one, not to it, and is skipped;
 * - each function defined inside the module's `__using__` macro is `injected`: it is what `use` defines in the user.
 */
export function attachUseMixins(lines: readonly string[], classes: ClassInfo[], importsOf: () => ImportInfo[]): void {
  const quotes: Array<{ line: number; endLine: number }> = [];
  for (const cls of classes) {
    const macro = cls.methods.find((m) => m.name === "__using__");
    if (!macro) continue;
    quotes.push({ line: macro.line, endLine: macro.endLine });
    for (const m of cls.methods) if (m !== macro && m.line > macro.line && m.line <= macro.endLine) m.injected = true;
  }
  if (!lines.some((l) => /^\s*use\s/.test(l))) return;
  const aliases = elixirAliases(lines, importsOf());
  for (let i = 0; i < lines.length; i++) {
    const m = USE_RE.exec(lines[i] ?? "");
    if (!m) continue;
    const line = i + 1;
    if (quotes.some((q) => line > q.line && line <= q.endLine)) continue;
    // The innermost module around the line owns it.
    let owner: ClassInfo | undefined;
    for (const cls of classes) if (cls.line <= line && line <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
    if (!owner) continue;
    const written = m[1]!;
    const head = written.split(".")[0]!;
    const full = aliases.get(head);
    const name = full ? full + written.slice(head.length) : written;
    const list = (owner.mixins ??= []);
    if (!list.some((x) => x.name === name)) list.push({ name, kind: "include", injectedOnly: true });
  }
}
