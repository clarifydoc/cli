/**
 * The cells of a Robot Framework file. A line is cells separated by a tab or two or more spaces (or ` | ` in the pipe
 * format); a row whose first cell is `...` continues the row above. Section headers (`*** Test Cases ***`) divide the
 * file; a comment line (`#`) and an empty line are no row. Read once per lines array.
 */

export type RobotSection = "settings" | "variables" | "tests" | "keywords" | "comments" | "none";

export interface RobotRow {
  /** 1-based line the row starts on. */
  line: number;
  section: RobotSection;
  /** The row begins in column 0 (a test or keyword name, a setting) rather than indented (a body row). */
  atColumnZero: boolean;
  cells: string[];
  /** 0-based column of each cell on the row's first line (a continuation's cells repeat the last column). */
  columns: number[];
}

const HEADER = /^\*+[ \t]*([A-Za-z ]+?)[ \t]*\**[ \t]*$/;

function sectionOf(name: string): RobotSection {
  const n = name.toLowerCase();
  if (n === "settings" || n === "setting") return "settings";
  if (n === "variables" || n === "variable") return "variables";
  if (n === "test cases" || n === "test case" || n === "tasks" || n === "task") return "tests";
  if (n === "keywords" || n === "keyword") return "keywords";
  return "comments";
}

function splitCells(line: string): { cells: string[]; columns: number[] } {
  const cells: string[] = [];
  const columns: number[] = [];
  if (/^\|[ \t]/.test(line)) {
    let at = 1;
    for (const part of line.slice(1).split(/[ \t]\|(?=[ \t]|$)/)) {
      const text = part.trim();
      if (text) { cells.push(text); columns.push(at + part.indexOf(text)); }
      at += part.length + 2;
    }
    return { cells, columns };
  }
  const re = /[^\s](?:[^\t]*?[^\s])?(?=\t| {2,}|\s*$)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    // A single space inside a cell is part of it; the lazy match stops at the first gap of two spaces or a tab.
    cells.push(m[0]);
    columns.push(m.index);
  }
  return { cells, columns };
}

const memos = new WeakMap<readonly string[], readonly RobotRow[]>();

export function robotRows(lines: readonly string[]): readonly RobotRow[] {
  const hit = memos.get(lines);
  if (hit) return hit;
  const rows: RobotRow[] = [];
  let section: RobotSection = "none";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "" || /^[ \t]*#/.test(line)) continue;
    if (line.startsWith("*")) {
      const h = HEADER.exec(line);
      if (h) { section = sectionOf(h[1]!); continue; }
    }
    const { cells, columns } = splitCells(line);
    if (cells.length === 0) continue;
    if (cells[0] === "..." && rows.length > 0 && rows[rows.length - 1]!.section === section) {
      const prev = rows[rows.length - 1]!;
      prev.cells.push(...cells.slice(1));
      prev.columns.push(...columns.slice(1));
      continue;
    }
    rows.push({ line: i + 1, section, atColumnZero: line.startsWith("|") ? !/^\|[ \t]*\|/.test(line) : !/^[ \t]/.test(line), cells, columns });
  }
  memos.set(lines, rows);
  return rows;
}
