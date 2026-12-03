import type { FileAnalysis, FunctionInfo } from "../../../types/analysis.js";
import type { PreprocessOutcome } from "../../../types/language-plugin.js";
import { sqlAccessRow, statementAccesses } from "../shared/sql-string-sources.js";

/** Past this many characters of code (outputs and markdown are dropped first) a notebook is skipped. */
export const NOTEBOOK_MAX_CODE_CHARS = 2_000_000;

/** Cell magics whose body is still Python run by the kernel; every other `%%name` cell is blanked. */
const PYTHON_CELL_MAGICS = new Set(["time", "timeit", "capture", "python", "python3", "prun", "debug"]);

interface NotebookCell {
  cell_type?: string;
  source?: string | string[];
}

interface Notebook {
  cells?: NotebookCell[];
  metadata?: { kernelspec?: { language?: string; name?: string }; language_info?: { name?: string } };
}

/**
 * Blank the IPython magic lines of one cell: a line whose first character is `%` or `!` and that sits
 * outside any string, bracket or backslash continuation (`x = (a\n  % b)` and a line inside a triple-quoted
 * string stay), with the backslash-continued lines of the magic itself. `obj?` / `obj??` help lines go too.
 */
function blankMagics(lines: string[], cellMagic: boolean): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null; // an open triple-quoted string
  let continued = false; // the previous (magic) line ended in a backslash
  lines.forEach((line, i) => {
    if (i === 0 && cellMagic) {
      out.push("");
      return;
    }
    const top = quote === null && depth === 0;
    if (continued || (top && (/^\s*[%!]/.test(line) || /^\s*[\w.]+\?\??\s*$/.test(line)))) {
      continued = /\\\s*$/.test(line);
      out.push("");
      return;
    }
    out.push(line);
    for (let j = 0; j < line.length; j++) {
      const c = line[j]!;
      if (quote) {
        if (c === "\\") j++;
        else if (line.startsWith(quote, j)) { quote = null; j += 2; }
        continue;
      }
      if (c === "#") break;
      if (c === '"' || c === "'") {
        if (line.startsWith(c.repeat(3), j)) { quote = c.repeat(3); j += 2; continue; }
        for (j++; j < line.length && line[j] !== c; j++) if (line[j] === "\\") j++;
      } else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    }
  });
  return out;
}

function cellSource(cell: NotebookCell): string {
  const s = cell.source;
  return Array.isArray(s) ? s.join("") : typeof s === "string" ? s : "";
}

/** The kernel's language, lower case; `null` when the notebook states none (read as Python). */
function kernelLanguage(nb: Notebook): string | null {
  const m = nb.metadata;
  const stated = m?.language_info?.name ?? m?.kernelspec?.language;
  return stated ? stated.toLowerCase() : null;
}

/** The statements of a `%%sql` cell body, each with the 0-based line it starts on: `;` ends one outside quotes, comments are dropped. */
function sqlStatements(lines: readonly string[]): Array<{ text: string; at: number }> {
  const out: Array<{ text: string; at: number }> = [];
  let cur = "";
  let at = -1;
  let quote: string | null = null;
  let block = false;
  const flush = (): void => {
    if (cur.trim() !== "") out.push({ text: cur.trim(), at });
    cur = "";
    at = -1;
  };
  lines.forEach((line, i) => {
    for (let j = 0; j < line.length; j++) {
      const c = line[j]!;
      if (block) { if (c === "*" && line[j + 1] === "/") { block = false; j++; } continue; }
      if (quote) { cur += c; if (c === quote) quote = null; continue; }
      if (c === "-" && line[j + 1] === "-") break;
      if (c === "/" && line[j + 1] === "*") { block = true; j++; continue; }
      if (c === ";") { flush(); continue; }
      if (c === "'" || c === '"') quote = c;
      if (at < 0 && !/\s/.test(c)) at = i;
      cur += c;
    }
    cur += "\n";
  });
  flush();
  return out;
}

/**
 * The data access of `%%sql` cells, as the shared SQL statement reader states it (`statementAccesses`, the reader
 * inline SQL in code uses): each cell is a pseudo-function `sql_cell_<n>` spanning the cell's own lines in the
 * concatenated code (a `%%sql` cell keeps one blank line per cell line there, so a statement's line is exact), and
 * each table it reads or writes is a `database` row on the statement's first line.
 */
function sqlCellsPostExtract(cells: ReadonlyArray<{ n: number; start: number; lines: readonly string[] }>): (analysis: FileAnalysis) => void {
  return (analysis) => {
    for (const cell of cells) {
      const body = cell.lines.slice(1);
      let any = false;
      for (const st of sqlStatements(body)) {
        for (const hit of statementAccesses(st.text)) {
          const line = cell.start + 1 + st.at;
          analysis.dataSources.push(sqlAccessRow(hit, hit.routine ? "EXEC" : hit.joined ? "SELECT" : hit.verb, line));
          any = true;
        }
      }
      if (!any) continue;
      const fn: FunctionInfo = { name: `sql_cell_${cell.n}`, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: [], line: cell.start, endLine: cell.start + cell.lines.length - 1 };
      analysis.functions.push(fn);
    }
  };
}

/**
 * A Julia-kernel notebook as the Julia it runs: the code cells one after the other, a line starting with `;` (shell),
 * `]` (package mode) or `?` (help) at the top level blanked (`blankJuliaModes`), so a notebook's `using Garage` and its `function`s are read as a `.jl` file.
 */
function notebookJulia(nb: Notebook): PreprocessOutcome | { skip: string } {
  const parts: string[] = [];
  let size = 0;
  for (const cell of nb.cells ?? []) {
    if (cell.cell_type !== "code") continue;
    const text = blankJuliaModes(cellSource(cell).split(/\r?\n/)).join("\n");
    size += text.length;
    if (size > NOTEBOOK_MAX_CODE_CHARS) return { skip: "notebook code past the size limit" };
    parts.push(text);
  }
  return { sourceText: parts.join("\n\n") + "\n", language: "julia", codeOnly: true, postExtract: markLocal };
}

/**
 * Blank the REPL-mode lines of a Julia cell: a `;` (shell), `]` (package) or `?` (help) first character on a line outside
 * every open bracket, string and block comment. A `]` closing an open `[`, and
 * a `?` continuing a ternary inside brackets, stay.
 */
function blankJuliaModes(lines: string[]): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null; // an open triple-quoted string
  let comment = false; // an open `#= … =#` block
  for (const line of lines) {
    const top = quote === null && !comment && depth === 0;
    if (top && /^\s*[;\]?]/.test(line)) {
      out.push("");
      continue;
    }
    out.push(line);
    for (let j = 0; j < line.length; j++) {
      const c = line[j]!;
      if (comment) { if (c === "=" && line[j + 1] === "#") { comment = false; j++; } continue; }
      if (quote) {
        if (c === "\\") j++;
        else if (line.startsWith(quote, j)) { quote = null; j += 2; }
        continue;
      }
      if (c === "#") {
        if (line[j + 1] === "=") { comment = true; j++; continue; }
        break;
      }
      if (c === '"') {
        if (line.startsWith('"""', j)) { quote = '"""'; j += 2; continue; }
        for (j++; j < line.length && line[j] !== '"'; j++) if (line[j] === "\\") j++;
      } else if (c === "(" || c === "[" || c === "{") depth++;
      else if (c === ")" || c === "]" || c === "}") depth = Math.max(0, depth - 1);
    }
  }
  return out;
}

/** A notebook's own definitions are link targets for the notebook's calls only (`FileAnalysis.localDefinitions`). */
function markLocal(analysis: FileAnalysis): void {
  analysis.localDefinitions = true;
}

/**
 * A Jupyter notebook as the Python it runs: the code cells, one after the other (a blank line between
 * cells), markdown cells and outputs dropped, IPython line magics (`%x`, `!cmd`) and shell/SQL cell magics
 * blanked. Lines of the result are the concatenated text's, not the notebook JSON's.
 *
 * A Julia kernel is read as Julia (`notebookJulia`). Only a Python kernel's code cells count (`language_info.name` / `kernelspec.language`; none stated = Python; R,
 * Julia… are skipped with their reason). Every `%%` cell magic except `%%time`/`%%timeit`/`%%capture`/`%%python`/
 * `%%prun`/`%%debug` (`%%bash`, `%%writefile`…) is blanked whole; a `%%sql` cell is blanked too, but keeps its lines
 * (one blank line per cell line) and its SQL is read as data access by `postExtract`. Code past 2 M characters is skipped.
 * `PreprocessOutcome.codeOnly` makes the line count and the `minified` flag come from the joined text (an image output
 * line would otherwise mark every notebook minified and unauthored). A notebook is a dead-code entry.
 */
export function notebookPython(rawSource: string): PreprocessOutcome | { skip: string } {
  let nb: Notebook;
  try {
    nb = JSON.parse(rawSource) as Notebook;
  } catch {
    return { skip: "not valid notebook JSON" };
  }
  if (!nb || !Array.isArray(nb.cells)) return { skip: "no nbformat 4 cells" };
  const lang = kernelLanguage(nb);
  if (lang === "julia") return notebookJulia(nb);
  if (lang !== null && lang !== "python") return { skip: `notebook kernel is ${lang}, not Python` };
  const parts: string[] = [];
  const sqlCells: Array<{ n: number; start: number; lines: readonly string[] }> = [];
  let size = 0;
  let codeCells = 0;
  /** The 1-based line of the next cell in the joined text (a blank line sits between cells). */
  let nextLine = 1;
  for (const cell of nb.cells) {
    if (cell.cell_type !== "code") continue;
    codeCells++;
    const lines = cellSource(cell).split(/\r?\n/);
    const first = lines[0]?.match(/^\s*%%(\w+)/);
    if (first && first[1]!.toLowerCase() === "sql") {
      sqlCells.push({ n: codeCells, start: nextLine, lines });
      size += lines.reduce((n, l) => n + l.length + 1, 0);
      if (size > NOTEBOOK_MAX_CODE_CHARS) return { skip: "notebook code past the size limit" };
      parts.push(lines.map(() => "").join("\n"));
      nextLine += lines.length + 1;
      continue;
    }
    if (first && !PYTHON_CELL_MAGICS.has(first[1]!.toLowerCase())) continue;
    const kept = blankMagics(lines, first !== null);
    const text = kept.join("\n");
    size += text.length;
    if (size > NOTEBOOK_MAX_CODE_CHARS) return { skip: "notebook code past the size limit" };
    parts.push(text);
    nextLine += kept.length + 1;
  }
  const sql = sqlCells.length > 0 ? sqlCellsPostExtract(sqlCells) : null;
  return { sourceText: parts.join("\n\n") + "\n", language: "python", codeOnly: true, postExtract: (analysis) => { markLocal(analysis); sql?.(analysis); } };
}
