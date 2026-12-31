import type { ExportInfo, ImportInfo } from "../../../types/analysis.js";

/** A directive's start: `import 'x'`, `export "x"`, `part 'x'` (never `part of`). */
const DIRECTIVE = /^\s*(import|export|part)\s+(?=['"])/;
/** A conditional import's other branch: `if (dart.library.html) 'io_web.dart'`. */
const BRANCH = /\bif\s*\([^)]*\)\s*['"]([^'"]+)['"]/g;

/** The prefix an import gives its library's names (`as away`, `deferred as away`). */
const PREFIX = /\bas\s+([A-Za-z_$]\w*)/;

/** The names after `show`, and those after `hide`, which the import leaves out. A name in the list may be `hide` itself. */
function listedNames(tail: string): { shown: string[]; hidden: string[] } {
  const shown: string[] = [];
  const hidden: string[] = [];
  let list: string[] | undefined;
  // Behind a name only a comma goes on with the list.
  let ended = false;
  for (const [word] of tail.matchAll(/[A-Za-z_$][\w$]*|,/g)) {
    if (word === ",") ended = false;
    else if (list && !ended) {
      list.push(word);
      ended = true;
    } else {
      list = word === "show" ? shown : word === "hide" ? hidden : undefined;
      ended = false;
    }
  }
  return { shown, hidden };
}

/**
 * Dart's `import` / `export` / `part` directives, each over as many lines as it
 * takes. An import without a prefix (`as p`) puts the library's top-level names
 * in scope (`inScope`: those `show` names, else all but those `hide` names), one with a prefix the prefix
 * alone (`isNamespace`, `namesOnly`). Each branch of a
 * conditional import (`import 'io_stub.dart' if (dart.library.html)
 * 'io_web.dart'`) is an import; names resolve against the first, as the
 * analyzer reads them. A `part` shares one scope with its library
 * (`inScope.shared`): each sees the other's declarations and imports.
 */
export function extractDartImports(lines: string[]): ImportInfo[] {
  return readDirectives(lines).imports;
}

/**
 * A barrel's `export 'src/club.dart';` forwards that library's names (all of them, or the `show` list): one
 * `re-export` row per shown name, else `*`. `hide` is not followed — the hidden names stay forwarded, a name an
 * importer then reaches only when no other definition of it competes.
 */
export function extractDartReExports(lines: string[]): ExportInfo[] {
  return readDirectives(lines).exports;
}

function readDirectives(lines: string[]): { imports: ImportInfo[]; exports: ExportInfo[] } {
  const out: ImportInfo[] = [];
  const exported: ExportInfo[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = DIRECTIVE.exec(lines[i]!);
    if (!m) continue;
    const kind = m[1]!;
    let text = lines[i]!.slice(m[0].length).replace(/\/\/.*$/, "");
    let j = i;
    while (!text.includes(";") && j + 1 < lines.length && j - i < 10) text += " " + lines[++j]!.replace(/\/\/.*$/, "");
    const statement = text.slice(0, text.includes(";") ? text.indexOf(";") : undefined);
    const first = /^(['"])([^'"]+)\1/.exec(statement.trimStart());
    if (!first) continue;
    const branches = [...statement.matchAll(BRANCH)].map((b) => b[1]!);
    // The prefix, `show` and `hide` come after the last URI.
    const lastUri = branches.at(-1) ?? first[2]!;
    const tail = statement.slice(statement.lastIndexOf(lastUri) + lastUri.length + 1);
    const prefix = PREFIX.exec(tail)?.[1];
    const { shown, hidden } = listedNames(tail);
    const specifiers = kind === "part" ? [] : prefix ? [prefix] : shown;
    const prefixed = kind === "import" && prefix !== undefined;
    const base = { specifiers, isDefault: false, isNamespace: prefixed, isType: false, line: i + 1, ...(prefixed ? { namesOnly: true as const } : {}) };
    const scope: ImportInfo["inScope"] =
      kind === "part" ? { module: first[2]!, shared: true }
        : kind === "import" && !prefixed ? { module: first[2]!, ...(shown.length ? { names: shown } : {}), ...(hidden.length ? { except: hidden } : {}) }
          : undefined;
    out.push({ source: first[2]!, ...base, ...(scope ? { inScope: scope } : {}) });
    if (kind === "export") {
      for (const name of shown.length ? shown : ["*"]) exported.push({ name, kind: "re-export", line: i + 1, source: first[2]! });
    }
    for (const branch of branches) out.push({ source: branch, ...base });
    i = j;
  }
  return { imports: out, exports: exported };
}
