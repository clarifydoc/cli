import type { CallInfo, DataSourceInfo, FunctionInfo, ImportInfo, ParamInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { robotRows, type RobotRow } from "./rows.js";

/**
 * Robot Framework regex spec. A file is sections (`*** Settings ***`, `*** Test Cases ***`, `*** Keywords ***`) of
 * rows (rows.ts). A column-0 name in Test Cases is a test (`FunctionInfo.testCase`, kind `case`), in Keywords a user
 * keyword; both are functions that own the keyword calls of their body: the first cell of a row after any `${x}=`
 * assignment cells, the keyword after the condition of an inline `IF`, the keyword a `[Setup]` / `[Teardown]` /
 * `[Template]` names. `Suite Setup`, `Test Setup` (and their teardowns) in Settings are hooks calling their keyword.
 * Robot matches keyword names ignoring case, spaces and underscores, and a keyword with embedded arguments
 * (`Club ${name} scores`) by pattern: a call is spelled as the keyword of the same file it names. A file that imports
 * a Python library also gets the snake_case spelling of each multi-word call it does not define (`Kickoff Match` →
 * `kickoff_match`), the name of the library function. `Library x.py`, `Resource y.resource` are imports (a bare
 * library name or a variable path is none). RequestsLibrary requests with a literal path are api-calls.
 */

/** Control-flow and structure words that start a row but are no keyword call. */
const CONTROL = new Set(["FOR", "END", "TRY", "EXCEPT", "FINALLY", "WHILE", "RETURN", "BREAK", "CONTINUE", "VAR", "GROUP", "\\", "IN", "IN RANGE", "IN ENUMERATE", "IN ZIP"]);
const ASSIGNMENT = /^[$@&]\{[^}]*\}(?:\[[^\]]*\])*[ \t]*=?$/;

/** Robot's name match: case, spaces and underscores ignored. */
function norm(name: string): string {
  return name.toLowerCase().replace(/[ _]/g, "");
}

const FUNCTION = /^([^\s#*.|][^\t]*?)(?=\s{2,}|\t|\s*$)/;

interface RowIndex {
  rows: readonly RobotRow[];
  byLine: Map<number, number>;
}
const indexes = new WeakMap<readonly string[], RowIndex>();
function indexOf(lines: readonly string[]): RowIndex {
  let idx = indexes.get(lines);
  if (!idx) {
    const rows = robotRows(lines);
    indexes.set(lines, (idx = { rows, byLine: new Map(rows.map((r, k) => [r.line, k])) }));
  }
  return idx;
}
/** The row starting on a 1-based line, per lines array. */
function rowAt(lines: readonly string[], line: number): RobotRow | undefined {
  const idx = indexOf(lines);
  const k = idx.byLine.get(line);
  return k === undefined ? undefined : idx.rows[k];
}
/** The indented rows that start after line `from` and no later than line `to`, in order. */
function bodyRows(lines: readonly string[], from: number, to: number): RobotRow[] {
  const idx = indexOf(lines);
  const out: RobotRow[] = [];
  // Rows are in line order: the first row after `from` is found by the next row index of a line at or past it.
  let lo = 0;
  let hi = idx.rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (idx.rows[mid]!.line <= from) lo = mid + 1;
    else hi = mid;
  }
  for (let k = lo; k < idx.rows.length && idx.rows[k]!.line <= to; k++) if (!idx.rows[k]!.atColumnZero) out.push(idx.rows[k]!);
  return out;
}

function parseArgument(cell: string): ParamInfo | null {
  const m = /^[$@&]\{([^}]+)\}(?:[ \t]*=[ \t]*(.*))?$/.exec(cell.replace(/\\=/g, "="));
  if (!m) return null;
  return { name: m[1]!, type: null, defaultValue: m[2]?.trim() || null };
}

/** The first cell index of a row that holds the keyword call, or -1; `after` is how many cells the keyword's own row skips. */
function keywordCell(cells: readonly string[]): number {
  let i = 0;
  const first = cells[0]!;
  if (first.startsWith("[")) {
    const tag = first.toLowerCase();
    return (tag === "[setup]" || tag === "[teardown]" || tag === "[template]") && cells[1] ? 1 : -1;
  }
  while (i < cells.length && ASSIGNMENT.test(cells[i]!)) i++;
  const head = cells[i];
  if (head === undefined) return -1;
  const upper = head.toUpperCase();
  if (upper === "IF" || upper === "ELSE IF") return cells[i + 2] !== undefined ? i + 2 : -1;
  if (upper === "ELSE") return cells[i + 1] !== undefined ? i + 1 : -1;
  if (CONTROL.has(upper) || /^[$@&]\{/.test(head) || head === "...") return -1;
  return i;
}

/** The keyword definitions of a file: normalized name → written name, and the embedded-argument ones as patterns. */
function definitions(fns: readonly FunctionInfo[], lines: readonly string[]): { exact: Map<string, string>; embedded: Array<{ re: RegExp; name: string }> } {
  const exact = new Map<string, string>();
  const embedded: Array<{ re: RegExp; name: string }> = [];
  for (const f of fns) {
    if (rowAt(lines, f.line)?.section !== "keywords") continue;
    if (/[$@&]\{/.test(f.name)) {
      const source = f.name.split(/[$@&]\{[^}]*\}/).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+?)");
      embedded.push({ re: new RegExp(`^${source}$`, "i"), name: f.name });
    } else exact.set(norm(f.name), f.name);
  }
  return { exact, embedded };
}

function snake(name: string): string {
  return name.trim().toLowerCase().replace(/[ ]+/g, "_");
}

function importsPython(lines: readonly string[]): boolean {
  return robotImports(lines).some((i) => i.source.endsWith(".py"));
}

/** `Library  x.py`, `Resource  y.resource`: the files the suite names (a bare library, a variable path or an absolute one is none). */
export function robotImports(lines: readonly string[]): ImportInfo[] {
  const out: ImportInfo[] = [];
  for (const row of robotRows(lines)) {
    if (row.section !== "settings" || row.cells.length < 2) continue;
    const kind = row.cells[0]!.toLowerCase();
    if (kind !== "library" && kind !== "resource") continue;
    let path = row.cells[1]!.replace(/^\$\{(?:CURDIR|\/)\}[/\\]?/, "");
    if (/[$@&]\{/.test(path) || /^(?:[A-Za-z]:|\/)/.test(path) || path.includes("://")) continue;
    if (kind === "library" ? !/\.py$/.test(path) : !/\.(?:resource|robot|txt|py)$/.test(path)) continue;
    path = path.replace(/\\/g, "/");
    if (!path.startsWith("./") && !path.startsWith("../")) path = `./${path}`;
    out.push({ source: path, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: row.line });
  }
  return out;
}

const HOOK_SETTINGS = new Set(["suite setup", "suite teardown", "test setup", "test teardown", "test template", "task setup", "task teardown", "task template"]);

function callsOf(rows: readonly RobotRow[], defs: ReturnType<typeof definitions>, python: boolean): CallInfo[] {
  const calls: CallInfo[] = [];
  for (const row of rows) {
    const k = keywordCell(row.cells);
    if (k < 0) continue;
    const written = row.cells[k]!;
    if (!/^[A-Za-z]/.test(written)) continue;
    const found = defs.exact.get(norm(written)) ?? defs.embedded.find((d) => d.re.test(written))?.name;
    const column = row.columns[k] ?? 0;
    const call: CallInfo = { name: found ?? written, kind: "internal", target: null, line: row.line, column };
    // The library function's spelling, tried by the linker only when the keyword's own finds nothing.
    if (!found && python && /[ ]/.test(written) && !/[$@&]\{/.test(written)) call.fallbackName = snake(written);
    calls.push(call);
  }
  return calls;
}

const VERB = /^(get|post|put|patch|delete|head|options)(?:[ _]*on[ _]*session|[ _]*request)?$/i;
const SESSION = /^create[ _]*(?:(?:client[ _]*cert|digest|ntlm|custom)[ _]*)?session$/i;

/** The literal variables of the file's own `*** Variables ***` (`${BASE}  http://host/api`). */
function literalVariables(lines: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const row of robotRows(lines)) {
    const m = row.section === "variables" ? /^\$\{([^}]+)\}=?$/.exec(row.cells[0]!) : null;
    if (m && row.cells.length === 2 && !/[$@&]\{/.test(row.cells[1]!)) out.set(m[1]!, row.cells[1]!);
  }
  return out;
}

/** The path of a URL cell: scheme and host dropped, a leading `${var}` is a base (its literal value when the file states it), a `${var}` after text is `{var}`. */
function pathOf(cell: string, vars: ReadonlyMap<string, string>): string | null {
  let text = cell.replace(/^url=/i, "");
  text = text.replace(/^\$\{([^}]+)\}/, (whole, name: string) => vars.get(name) ?? whole);
  text = text.replace(/^[$@&]\{[^}]*\}/, "").replace(/^https?:\/\/[^/?#]*/i, "");
  text = text.split(/[?#]/)[0]!.replace(/[$@&]\{([^}]*)\}/g, (_m, n: string) => `{${n.replace(/[^\w]/g, "") || "value"}}`);
  return text.startsWith("/") ? text : null;
}

function robotHttp(lines: readonly string[]): DataSourceInfo[] {
  const out: DataSourceInfo[] = [];
  const bases = new Map<string, string>();
  const vars = literalVariables(lines);
  for (const row of robotRows(lines)) {
    if (row.section !== "tests" && row.section !== "keywords") continue;
    let i = 0;
    while (i < row.cells.length && ASSIGNMENT.test(row.cells[i]!)) i++;
    const kw = row.cells[i];
    if (!kw) continue;
    if (SESSION.test(kw)) {
      const alias = row.cells[i + 1];
      const base = row.cells[i + 2];
      if (alias && base) bases.set(alias, pathOf(base, vars)?.replace(/(?<!\/)\/+$/, "") ?? "");
      continue;
    }
    const verb = VERB.exec(kw);
    if (!verb) continue;
    const withSession = /session|request/i.test(kw);
    const urlCell = row.cells[i + (withSession ? 2 : 1)];
    if (!urlCell || /^\w+=/.test(urlCell) && !/^url=/i.test(urlCell)) continue;
    const path = pathOf(urlCell, vars);
    if (!path) continue;
    const base = withSession ? bases.get(row.cells[i + 1]!) ?? "" : "";
    const method = verb[1]!.toUpperCase();
    const target = `${base}${path}`;
    out.push({ kind: "api-call", name: `${method} ${target}`, httpMethod: method, target, calls: [], line: row.line, column: row.columns[i] ?? 0 });
  }
  return out;
}

export const robotSpec: RegexLangSpec = {
  language: "robot",
  extensions: [".robot", ".resource"],
  indentBased: true,
  lineCommentPrefixes: ["#"],
  functionPatterns: [{
    pattern: FUNCTION,
    keywordNames: true,
    accept: (lines, i) => {
      const row = rowAt(lines, i + 1);
      return !!row && row.atColumnZero && (row.section === "tests" || row.section === "keywords");
    },
  }],
  classPatterns: [],
  importPatterns: [],
  extractImports: robotImports,
  // Calls are read from cells (`postProcessFunctions`); the line patterns read none.
  callPatterns: [{ pattern: /(?!)/, buildName: (m) => ({ name: m[0], leafName: m[0] }), replacesBaseline: true }],
  extractParams: (lines, i) => {
    const { rows, byLine } = indexOf(lines);
    const start = byLine.get(i + 1) ?? -1;
    const params: ParamInfo[] = [];
    for (let k = start + 1; start >= 0 && k < rows.length && !rows[k]!.atColumnZero; k++) {
      if (rows[k]!.cells[0]?.toLowerCase() === "[arguments]") {
        for (const cell of rows[k]!.cells.slice(1)) {
          const p = parseArgument(cell);
          if (p) params.push(p);
        }
        break;
      }
    }
    return params;
  },
  postProcessFunctions: (lines, fns, filePath) => {
    const rows = robotRows(lines);
    const suite = (filePath ?? "").replace(/^.*\//, "").replace(/\.[^.]*$/, "");
    const defs = definitions(fns, lines);
    const python = importsPython(lines);
    const keywordTitles = new Set(fns.filter((f) => rowAt(lines, f.line)?.section !== "tests").map((f) => f.name.toLowerCase()));
    for (const fn of fns) {
      const head = rowAt(lines, fn.line);
      const body = bodyRows(lines, fn.line, fn.endLine);
      fn.calls = callsOf(body, defs, python);
      // A test keeps its plain title; its manifest (`testCasesAreNoLinkTarget`) keeps a keyword call off it. A keyword of
      // the same file with that title (Robot allows both) would share its symbol id, so that test is named `suite › title`.
      if (head?.section === "tests") {
        const title = fn.name;
        if (suite && keywordTitles.has(title.toLowerCase())) fn.name = `${suite} › ${title}`;
        fn.testCase = { title, path: suite ? [suite] : [], kind: "case" };
      }
    }
    // `Suite Setup  Start Server`: a hook calling the keyword it names.
    for (const row of rows) {
      if (row.section !== "settings" || !HOOK_SETTINGS.has(row.cells[0]!.toLowerCase()) || !row.cells[1]) continue;
      const name = row.cells[0]!;
      const call = callsOf([{ ...row, cells: ["[Setup]", ...row.cells.slice(1)] }], defs, python);
      fns.push({
        name, params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: call,
        line: row.line, endLine: row.line, testCase: { title: name, path: [], kind: "hook" },
      });
    }
    return fns;
  },
  extractDataSources: (lines) => robotHttp(lines),
};
