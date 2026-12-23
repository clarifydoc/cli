import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractPythonBlockNames, extractPythonModuleNames } from "./module-names.js";
import { extractJsModuleNames } from "../javascript/module-names.js";

describe("module-level names and the lines each owns", () => {
  it("Python: an assignment owns its comment above and the blank lines below; functions and imports bind none", async () => {
    const src = [
      "import os", // 1
      "", // 2
      "# the season limit", // 3
      "SEASON_LIMIT = 38", // 4
      "", // 5
      "league_router = Router(", // 6
      '    prefix="/clubs",', // 7
      ")", // 8
      "", // 9
      "def table():", // 10
      "    return 1", // 11
      "",
      "A, B = 1, 2",
      "Car.speed = 3",
    ].join("\n");
    const tree = await parseSource(src, "python" as never, "x.py");
    expect(extractPythonModuleNames(tree!, src)).toEqual([
      { name: "SEASON_LIMIT", line: 3, endLine: 5 },
      { name: "league_router", line: 6, endLine: 9 },
      { name: "A", line: 13, endLine: 13 },
      { name: "B", line: 13, endLine: 13 },
    ]);
  });

  it("a comment trailing the statement above stays with it", async () => {
    const src = ["A = 1  # note", "B = 2", ""].join("\n");
    const tree = await parseSource(src, "python" as never, "x.py");
    expect(extractPythonModuleNames(tree!, src)).toEqual([
      { name: "A", line: 1, endLine: 1 },
      { name: "B", line: 2, endLine: 2 },
    ]);
  });

  it("Python: a walrus of a top-level statement binds its name; one in a lambda or a function does not", async () => {
    const src = ["(draw := make())", "cup = (bay := 3) + 1", "pick = lambda: (pit := 2)", "seats = [(last := s) for s in rows]", "def lap(): (gear := 1)"].join("\n");
    const tree = await parseSource(src, "python" as never, "x.py");
    expect(extractPythonModuleNames(tree!, src).map((n) => `${n.name}@${n.line}`)).toEqual(["draw@1", "cup@2", "bay@2", "pick@3", "seats@4", "last@4"]);
  });

  it("Python: the blocks of a package's index file bind names; another file's are not stated", async () => {
    const src = [
      "top = 1",
      "if (cup := make()):",
      "    fast = lap = 1",
      "for bay, (pit, *rest) in rows:",
      "    pass",
      "with load() as draw, load() as (gear, seat):",
      "    club.speed = 2",
      "try:",
      "    from .grid import grid",
      "except ImportError as error:",
      "    grid = None",
      "def league():",
      "    inner = 1",
    ].join("\n");
    const tree = await parseSource(src, "python" as never, "league/__init__.py");
    expect(extractPythonBlockNames(tree!, src, "league/__init__.py")).toEqual(["cup", "fast", "lap", "bay", "pit", "rest", "draw", "gear", "seat", "grid"]);
    expect(extractPythonBlockNames(tree!, src, "league/table.py")).toEqual([]);
  });

  it("TypeScript: const/let/var, exported or destructured, own their lines; a function declaration binds none", async () => {
    const src = ["import { x } from './x';", "", "export const LIMIT = 5;", "", "const { a, b: c, d = 1, e: f = DEFAULT } = cfg;", "function g() {}", "let late: number;"].join("\n");
    const tree = await parseSource(src, "typescript" as never, "x.ts");
    expect(extractJsModuleNames(tree!)).toEqual([
      { name: "LIMIT", line: 3, endLine: 4 },
      { name: "a", line: 5, endLine: 5 },
      { name: "c", line: 5, endLine: 5 },
      { name: "d", line: 5, endLine: 5 },
      { name: "f", line: 5, endLine: 5 },
      { name: "late", line: 7, endLine: 7 },
    ]);
  });

  it("the last name ends at its own statement: a component's template below the script is not its lines", async () => {
    // A single-file component's script as the parser sees it: the template after it is blanked out.
    const src = ["", "  let title = 'Club';", "", "", "", "", ""].join("\n");
    const tree = await parseSource(src, "typescript" as never, "x.ts");
    expect(extractJsModuleNames(tree!)).toEqual([{ name: "title", line: 2, endLine: 2 }]);
  });
});
