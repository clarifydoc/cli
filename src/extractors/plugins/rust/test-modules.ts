import type { FileAnalysis, RouteFact } from "../../../types/analysis.js";
import type { RouteResolver } from "../../route-resolvers/base.js";
import { closingAt } from "./data-sources.js";

/**
 * Rust keeps its tests beside the code, and what a test builds is a stub: a `#[cfg(test)] mod tests { … }` inside a
 * source file, or a file a `#[cfg(test)] mod club_test;` declaration loads (`#[path = "club_test.rs"]`). No path says
 * so — a production module may be called `under_test.rs` — the declaration does. A route such a module registers is a
 * test stub: the file states none inside an inline module, and the resolver below drops those of a declared file.
 */

/** The fact one file states: the `#[cfg(test)] mod name;` declarations (out of line), with the `#[path]` they carry. */
export const RUST_TEST_MODS_FACT = "rust:test-mods";

const ATTR = /^\s*#\[(.*)\]\s*$/;
/** `cfg(test)`, `cfg(all(test, …))`, as an attribute states it. */
export const CFG_TEST = /^cfg\(\s*(?:all\(\s*)?test\b/;
const MOD = /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)\s*([{;])/;

/** 1-based line spans of the inline `#[cfg(test)] mod x { … }` bodies, and the out-of-line `#[cfg(test)] mod x;` ones. */
export function rustTestModules(lines: readonly string[]): { spans: Array<[number, number]>; declared: Array<{ name: string; path?: string }> } {
  const spans: Array<[number, number]> = [];
  const declared: Array<{ name: string; path?: string }> = [];
  if (!lines.some((l) => l.includes("cfg(") && /cfg\(\s*(?:all\(\s*)?test\b/.test(l))) return { spans, declared };
  let text: string | undefined;
  const starts: number[] = [];
  for (let i = 0, at = 0; i < lines.length; at += lines[i]!.length + 1, i++) starts.push(at);
  for (let i = 0; i < lines.length; i++) {
    // A run of attribute lines, then the module: one of the attributes is `cfg(test)`.
    const attrs: string[] = [];
    let j = i;
    for (; j < lines.length && ATTR.test(lines[j]!); j++) attrs.push(ATTR.exec(lines[j]!)![1]!.trim());
    if (j === i) continue;
    i = j - 1;
    if (!attrs.some((a) => CFG_TEST.test(a))) continue;
    const m = MOD.exec(lines[j] ?? "");
    if (!m) continue;
    if (m[2] === ";") {
      const path = attrs.map((a) => /^path\s*=\s*"([^"]+)"$/.exec(a)?.[1]).find(Boolean);
      declared.push(path ? { name: m[1]!, path } : { name: m[1]! });
    } else {
      text ??= lines.join("\n");
      const open = starts[j]! + lines[j]!.indexOf("{", m.index);
      const close = closingAt(text, open);
      if (close > 0) spans.push([j + 1, text.slice(0, close).split("\n").length]);
    }
  }
  return { spans, declared };
}

/** Drops every route of a file a `#[cfg(test)] mod …;` declaration loads: the file is test code. */
export const rustTestModuleResolver: RouteResolver = {
  id: "rust-test-modules",
  languages: ["rust"],
  priority: 10,
  consumes: [RUST_TEST_MODS_FACT],
  resolve(analyses: FileAnalysis[]): void {
    const test = new Set<string>();
    for (const a of analyses) {
      const data = a.routeFacts?.find((f) => f.kind === RUST_TEST_MODS_FACT)?.data as { declared: Array<{ name: string; path?: string }> } | undefined;
      if (!data) continue;
      const slash = a.filePath.lastIndexOf("/");
      const dir = a.filePath.slice(0, slash + 1);
      const stem = a.filePath.slice(slash + 1).replace(/\.rs$/, "");
      // A file other than a `mod.rs`/`lib.rs`/`main.rs` holds its children in a folder named after it.
      const home = /^(?:mod|lib|main)$/.test(stem) ? dir : `${dir}${stem}/`;
      for (const d of data.declared) {
        if (d.path) test.add(normalize(`${dir}${d.path}`));
        else {
          test.add(`${home}${d.name}.rs`);
          test.add(`${home}${d.name}/mod.rs`);
        }
      }
    }
    if (test.size === 0) return;
    for (const a of analyses) if (test.has(a.filePath) && a.routes.length > 0) a.routes = [];
  },
};

function normalize(path: string): string {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "..") out.pop();
    else if (seg !== "." && seg !== "") out.push(seg);
  }
  return out.join("/");
}

export type { RouteFact };
