import type { ClassInfo, ImportInfo } from "../../../types/analysis.js";
import { elixirAliases } from "./member-effects.js";

const USE_RE = /^\s*use\s+([A-Z][\w.]*)/;

/**
 * What `use` means to a module, as two per-file facts the linker joins (core never reads Elixir):
 *
 * - each `use Some.Module` at a module's own level is a mixin of that module (`ClassInfo.mixins`, kind `include`,
 *   `injectedOnly`), named whole through the file's `alias` lines. A `use` inside a function body (a `quote`, as in `__using__`
 *   or a Phoenix `def controller`) or a heredoc belongs to the modules that call it, or is text, and is skipped;
 * - each function defined inside the module's `__using__` macro is `injected`: it is what `use` defines in the user;
 * - the `alias` and `use` lines of that macro's quote are what `use` also hands the user: `ClassInfo.injectedAliases`
 *   (name to module, as the quote's `alias` lines spell them) and `injectedUses` (the modules the quote `use`s, named
 *   whole through the file's `alias` lines). Core reads them through the user's mixin; a `use` in another function's
 *   quote (a Phoenix `controller`) is not read.
 */
export function attachUseMixins(lines: readonly string[], classes: ClassInfo[], importsOf: () => ImportInfo[]): void {
  for (const cls of classes) {
    const macro = cls.methods.find((m) => m.name === "__using__");
    if (!macro) continue;
    for (const m of cls.methods) if (m !== macro && m.line > macro.line && m.line <= macro.endLine) m.injected = true;
  }
  if (!lines.some((l) => /^\s*(?:use|alias)\s/.test(l))) return;
  const imports = importsOf();
  attachInjectedAliases(lines, classes, imports);
  const aliases = elixirAliases(lines, imports);
  // A line inside a triple-quoted heredoc (a `@moduledoc` showing an example) is text, not code. `open` is the
  // delimiter of the heredoc in progress; a line holding an odd number of delimiters opens or closes one.
  let open: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    const wasOpen: boolean = open !== null;
    const marker: string | null = open ?? (text.includes('"""') ? '"""' : text.includes("'''") ? "'''" : null);
    if (marker && text.split(marker).length % 2 === 0) open = wasOpen ? null : marker;
    if (wasOpen) continue;
    const m = USE_RE.exec(text);
    if (!m) continue;
    const line = i + 1;
    const macro = quoteMacroAround(lines, classes, line);
    if (macro) {
      const written = m[1]!;
      const head = written.split(".")[0]!;
      const full = aliases.get(head);
      const name = full ? full + written.slice(head.length) : written;
      const list = (macro.cls.injectedUses ??= []);
      if (!list.includes(name)) list.push(name);
      continue;
    }
    // A `use` inside any function body sits in a `quote`, which belongs to the modules that call the function.
    if (classes.some((c) => c.methods.some((f) => line > f.line && line <= f.endLine))) continue;
    // The innermost module around the line owns it.
    const owner = innermostModule(classes, line);
    if (!owner) continue;
    const written = m[1]!;
    const head = written.split(".")[0]!;
    const full = aliases.get(head);
    const name = full ? full + written.slice(head.length) : written;
    const list = (owner.mixins ??= []);
    if (!list.some((x) => x.name === name)) list.push({ name, kind: "include", injectedOnly: true });
  }
}

const USING_BLOCK_RE = /^(\s*)using(?:\s+\w+)?\s+do\s*(?:#.*)?$/;

/**
 * The module whose `__using__` macro, or ExUnit case template `using do` block, holds `line` (past its opening line).
 * A `using do` block ends at the first later line holding `end` at its own indent.
 */
function quoteMacroAround(lines: readonly string[], classes: readonly ClassInfo[], line: number): { cls: ClassInfo } | undefined {
  for (const cls of classes) {
    const macro = cls.methods.find((f) => f.name === "__using__");
    if (macro && line > macro.line && line <= macro.endLine) return { cls };
  }
  const owner = innermostModule(classes, line);
  if (!owner) return undefined;
  for (let i = line - 2; i >= owner.line; i--) {
    const m = USING_BLOCK_RE.exec(lines[i] ?? "");
    if (!m) continue;
    for (let j = i + 1; j < lines.length; j++) {
      const t = lines[j] ?? "";
      if (t.startsWith(`${m[1]}end`) && t.slice(m[1]!.length + 3).trim() === "") return j + 1 >= line ? { cls: owner } : undefined;
    }
    return undefined;
  }
  return undefined;
}

function innermostModule(classes: readonly ClassInfo[], line: number): ClassInfo | undefined {
  let owner: ClassInfo | undefined;
  for (const cls of classes) if (cls.line <= line && line <= cls.endLine && (!owner || cls.line > owner.line)) owner = cls;
  return owner;
}

/** The `alias` lines inside each `__using__` macro: `ClassInfo.injectedAliases` (an alias the user writes itself wins in core). */
function attachInjectedAliases(lines: readonly string[], classes: ClassInfo[], imports: readonly ImportInfo[]): void {
  for (const imp of imports) {
    if (!/^\s*alias\b/.test(lines[imp.line - 1] ?? "")) continue;
    const hit = quoteMacroAround(lines, classes, imp.line);
    if (!hit) continue;
    const map = (hit.cls.injectedAliases ??= {});
    for (const name of imp.specifiers) if (!(name in map)) map[name] = imp.source;
  }
}
