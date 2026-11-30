import type { RegexLangSpec } from "../shared/regex-base.js";
import type { ClassInfo } from "../../../types/analysis.js";

/**
 * Where a clause head's own body starts when the clause is written on one line (`mow() -> club:park().`):
 * after the `->` that follows the parameter list (and a `when` guard). -1 when the line ends at the arrow or
 * holds none. `from` is the end of the function name; the parameter list is skipped bracket by bracket.
 */
export function erlangInlineBodyColumn(line: string, from: number): number {
  if (from <= 0) return -1;
  let depth = 0;
  for (let k = from; k < line.length; k++) {
    const c = line[k]!;
    if (c === "%") return -1;
    // A character literal (`$(`, `$%`), a string and a quoted atom hold no bracket, arrow or comment.
    if (c === "$") { k++; continue; }
    if (c === '"' || c === "'") {
      for (k++; k < line.length && line[k] !== c; k++) if (line[k] === "\\") k++;
      continue;
    }
    if (c === "(" || c === "[" || c === "{") depth++;
    else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    else if (depth === 0 && c === "-" && line[k + 1] === ">") {
      const rest = line.slice(k + 2);
      return rest.trim() === "" || rest.trimStart().startsWith("%") ? -1 : k + 2;
    }
  }
  return -1;
}

/**
 * Erlang regex spec. Erlang has no `def` keyword and no classes — a file is a
 * module (`-module(name).`). Function clause heads sit at column 0 (`foo(X) ->`);
 * module attributes start with `-`, macros with `?`, and call expressions are
 * indented inside bodies, so a column-0 lowercase-atom-`(` is a function head.
 * Bodies are conventionally indented, so the indent block style approximates
 * clause extents.
 */
export const erlangSpec: RegexLangSpec = {
  language: "erlang",
  extensions: [".erl", ".hrl"],
  indentBased: true,
  lineCommentPrefixes: ["%"],
  inlineBodyColumn: erlangInlineBodyColumn,

  functionPatterns: [
    {
      pattern: /^([a-z][\w@]*)\s*\(/,
      isExported: () => true, // visibility is declared via `-export`, not per-clause
    },
  ],

  classPatterns: [],

  // A file is a module — model `-module(name)` as one file-scoped class (like
  // Perl packages), with all functions as its methods and `-behaviour(B)` OTP
  // behaviours as `implements` edges (gen_server etc. are interface-like).
  extractClasses: (lines, fns): ClassInfo[] => {
    let name: string | null = null;
    let line = 1;
    const implementsList: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      const mm = lines[i].match(/^-module\s*\(\s*([a-z][\w]*)/);
      if (mm) { name = mm[1]; line = i + 1; }
      const bm = lines[i].match(/^-behaviou?r\s*\(\s*([a-z][\w]*)/);
      if (bm) implementsList.push(bm[1]);
    }
    if (!name) return [];
    return [{
      name, extends: null, implements: implementsList, decorators: [],
      methods: fns, properties: [], isExported: true, line, endLine: lines.length,
    }];
  },

  importPatterns: [
    { pattern: /^-import\s*\(\s*([a-z][\w]*)/, getSource: (m) => m[1] },
    { pattern: /^-include(?:_lib)?\s*\(\s*"([^"]+)"/, getSource: (m) => m[1] },
  ],

  callPatterns: [
    {
      // Cross-module call: `gen_server:call(...)`, `lists:map(...)`, `epgsql:equery(...)`. Written
      // `module.function`, the module is the class the file's `-module(module)` declares, so the linker
      // reads the call as one on that class (a module no file declares stays unlinked).
      pattern: /(?<![\w@])([a-z][\w@]*)\s*:\s*([a-z][\w@]*)\s*\(/,
      // A function of a project module is no stdlib noise (`club:open()`, `club:close()`).
      buildName: (m) => ({ name: `${m[1]}.${m[2]}`, leafName: m[2]!, keepNoise: true }),
    },
    {
      // `?MODULE:f(...)` is the file's own function; any other module written as a macro or a variable
      // (`?SERVER:f(...)`, `Mod:f(...)`) names no module the text states: kept apart from the plain `f(...)`
      // so no function of that name captures it.
      pattern: /(?<![\w@])(\?[A-Za-z_]\w*|[A-Z_]\w*)\s*:\s*([a-z][\w@]*)\s*\(/,
      buildName: (m) => (m[1] === "?MODULE" ? { name: m[2]!, leafName: m[2]! } : { name: `${m[1]}:${m[2]}`, leafName: m[2]! }),
    },
  ],
};
