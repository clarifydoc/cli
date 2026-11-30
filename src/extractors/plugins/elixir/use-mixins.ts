import type { ClassInfo, ImportInfo } from "../../../types/analysis.js";
import { elixirAliases } from "./member-effects.js";

const USE_RE = /^\s*use\s+([A-Z][\w.]*)/;

/**
 * What `use` means to a module, as two per-file facts the linker joins (core never reads Elixir):
 *
 * - each `use Some.Module` at a module's own level is a mixin of that module (`ClassInfo.mixins`, kind `include`,
 *   `injectedOnly`), named whole through the file's `alias` lines. A `use` inside a function body (a `quote`, as in `__using__`
 *   or a Phoenix `def controller`) or a heredoc belongs to the modules that call it, or is text, and is skipped;
 * - each function defined inside the module's `__using__` macro is `injected`: it is what `use` defines in the user.
 */
export function attachUseMixins(lines: readonly string[], classes: ClassInfo[], importsOf: () => ImportInfo[]): void {
  // A `use` inside any function body sits in a `quote`, which belongs to the modules that call the function.
  const bodies: Array<{ line: number; endLine: number }> = [];
  for (const cls of classes) for (const m of cls.methods) bodies.push({ line: m.line, endLine: m.endLine });
  for (const cls of classes) {
    const macro = cls.methods.find((m) => m.name === "__using__");
    if (!macro) continue;
    for (const m of cls.methods) if (m !== macro && m.line > macro.line && m.line <= macro.endLine) m.injected = true;
  }
  if (!lines.some((l) => /^\s*use\s/.test(l))) return;
  const aliases = elixirAliases(lines, importsOf());
  // A line inside a triple-quoted heredoc (a `@moduledoc` showing an example) is text, not code.
  let heredoc = null as string | null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const marks: string | null = heredoc ?? (text.includes('"""') ? '"""' : text.includes("'''") ? "'''" : null);
    if (marks) {
      const odd = text.split(marks).length % 2 === 0;
      const inside: boolean = heredoc !== null;
      if (odd) heredoc = inside ? null : marks;
      if (inside) continue;
    }
    const m = USE_RE.exec(text);
    if (!m) continue;
    const line = i + 1;
    if (bodies.some((q) => line > q.line && line <= q.endLine)) continue;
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
