import type { ImportInfo } from "../../../types/analysis.js";

/** One import spec: an optional name (`alias`, `_`, `.`) and the quoted path. */
const SPEC = /^\s*(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"]+)"/;
const SINGLE = /^\s*import\s+(?:([A-Za-z_]\w*|\.|_)\s+)?"([^"]+)"/;
const BLOCK_OPEN = /^\s*import\s*\(/;

/**
 * The name a Go package is taken to have by a segment of its path, as `goimports` guesses it: without a leading `go-`, up to
 * the first character no identifier has (`go-pitch`, `pitch-go`, `pitch.v3`: `pitch`).
 */
function assumedName(segment: string): string {
  return /^\w+/.exec(segment.startsWith("go-") ? segment.slice(3) : segment)?.[0] ?? segment;
}

/**
 * The names a Go import path gives its package when the file names none: the last segment and the name it is taken to
 * mean (`assumedName`), and with a major-version suffix (`github.com/urfave/cli/v2`) also those of the segment before it — the
 * package is `cli`, or `v2` when the directory holds `package v2`.
 */
function packageNamesOfPath(source: string): string[] {
  const segments = source.split("/");
  const last = segments[segments.length - 1]!;
  // A directory `v2` may hold `package v2` (an in-module API version): both spellings are bound.
  const versioned = /^v(?:[2-9]|[1-9]\d+)$/.test(last) && segments.length > 1;
  const named = versioned ? segments[segments.length - 2]! : last;
  return [...new Set([assumedName(named), named, last])];
}

/**
 * Go imports: `import "fmt"`, `import pr "app/routers/api/packages"`, and
 * every entry of an `import ( … )` block — bare, aliased, blank (`_`) or
 * dot-imported. Only inside an import declaration: a line that merely starts
 * with a string (`"application/json",` in a slice literal) is not one.
 *
 * Specifiers name the package as the file refers to it — the alias when one
 * is given (`packages_router.CommonRoutes()`), else the path's last segment (`packageNamesOfPath`);
 * a blank import binds nothing, and a dot import puts the package's names
 * in scope (`inScope`).
 *
 * Imports are structural: only inside `import` declarations, aliases kept as the specifier (a per-line `"…"` pattern
 * took every string line for an import and missed `alias "path"`). Dot imports are `ImportInfo.inScope`. A process Go
 * starts (`exec.Command`) is an import carrying `executes: true` and shares nothing.
 */
export function extractGoImports(lines: string[]): ImportInfo[] {
  const out: ImportInfo[] = [];
  const push = (name: string | undefined, source: string, line: number) => {
    const specifiers = name === "_" ? [] : name && name !== "." ? [name] : packageNamesOfPath(source);
    out.push({
      source, specifiers, isDefault: false, isNamespace: false, isType: false, line,
      // A dot import's exported names are called bare (`Helper(1)`).
      ...(name === "." ? { inScope: { module: source } } : {}),
    });
  };
  let inBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\/\/.*$/, "");
    if (inBlock) {
      if (/^\s*\)/.test(line)) {
        inBlock = false;
        continue;
      }
      const m = SPEC.exec(line);
      if (m) push(m[1], m[2]!, i + 1);
      continue;
    }
    const single = SINGLE.exec(line);
    if (single) {
      push(single[1], single[2]!, i + 1);
      continue;
    }
    if (BLOCK_OPEN.test(line)) {
      // `import ("fmt")` on one line, or the block's first entry after `(`.
      const rest = line.slice(line.indexOf("(") + 1);
      const m = SPEC.exec(rest);
      if (m) push(m[1], m[2]!, i + 1);
      inBlock = !/\)\s*$/.test(rest);
    }
  }
  return out;
}
