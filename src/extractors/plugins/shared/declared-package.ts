import type { PackageEcosystem, PackageScope } from "../../../types/analysis.js";
import type { DeclaredPackage } from "../../../types/language-plugin.js";
import { parseJson } from "../../../core/cut-text.js";

/**
 * Helpers for the plugins' manifest parsers (`<lang>/package-manifests.ts`).
 * Leaf module: manifests import it, so it may import nothing but types.
 */

/** One declared dependency (field order is the order `project-summary.json` writes). */
export function declared(
  name: string,
  version: string | null,
  ecosystem: PackageEcosystem,
  scope: PackageScope,
  declaredIn: string,
): DeclaredPackage {
  return { name, version, ecosystem, scope, declaredIn };
}

/** A manifest's top-level JSON object, or null when the text does not parse. */
export function jsonObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = parseJson(text);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The value of `key` inside one of `sections` of a TOML text — the package's
 * own name in Cargo's `[package]` or pyproject's `[project]`. Bounded by the
 * section: a `name` in a later table (a dependency's) is not read.
 */
export function tomlSectionValue(text: string, sections: readonly string[], key: string): string | null {
  let inside = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const section = /^\[([^\]]+)\]$/.exec(line);
    if (section) { inside = sections.includes(section[1]!.trim()); continue; }
    if (!inside) continue;
    const kv = new RegExp(`^${key}\\s*=\\s*["']([^"']+)["']`).exec(line);
    if (kv) return kv[1]!;
  }
  return null;
}

/**
 * The string elements of the TOML array opening at `text[start]` (`[`), and
 * where it ends: quote-aware, so a `]` or `#` inside `"celery[redis]"` or a
 * marker's `'3.11'` neither closes it nor starts a comment; strings inside an
 * inline table (`{include-group = "lint"}`) are not elements.
 */
export function tomlStringArray(text: string, start: number): { items: string[]; end: number } {
  const items: string[] = [];
  let depth = 0;
  let braces = 0;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (c === "#") {
      const nl = text.indexOf("\n", i);
      if (nl < 0) return { items, end: text.length };
      i = nl;
      continue;
    }
    if (c === '"' || c === "'") {
      const triple = text.startsWith(c.repeat(3), i);
      const quote = triple ? c.repeat(3) : c;
      let j = i + quote.length;
      let value = "";
      while (j < text.length && !text.startsWith(quote, j)) {
        if (c === '"' && text[j] === "\\" && j + 1 < text.length) {
          value += text[j + 1];
          j += 2;
          continue;
        }
        value += text[j];
        j++;
      }
      if (braces === 0 && depth === 1) items.push(value);
      i = j + quote.length - 1;
      continue;
    }
    if (c === "{") braces++;
    else if (c === "}") braces = Math.max(0, braces - 1);
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return { items, end: i + 1 };
  }
  return { items, end: text.length };
}

/** The strings of `key = [...]` in the table `[table]` (a minimal line scan, not a TOML parser); empty when absent. */
export function tomlTableStrings(text: string, table: string, key: string): string[] {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `[${table}]`);
  if (start < 0) return [];
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (lines[i]!.startsWith("[")) { end = i; break; }
  }
  const body = lines.slice(start + 1, end).join("\n");
  // The key at a line start, then `=` and the array's `[`.
  for (let from = 0; from < body.length;) {
    const nl = body.indexOf("\n", from);
    const line = body.slice(from, nl < 0 ? body.length : nl);
    if (line.startsWith(key) && /^\s*=\s*\[/.test(line.slice(key.length))) {
      return tomlStringArray(body, from + line.indexOf("[", key.length) + 1 - 1).items;
    }
    if (nl < 0) break;
    from = nl + 1;
  }
  return [];
}
