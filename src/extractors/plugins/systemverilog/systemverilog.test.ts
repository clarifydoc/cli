import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { pluginFor } from "../../registry.js";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { systemverilogImports } from "./index.js";
import { resolveSystemVerilogImport } from "./resolve.js";

function analyze(src: string, path = "rtl/door.sv"): FileAnalysis {
  return extractWithRegex(src, path, "systemverilog");
}
const cls = (a: FileAnalysis, name: string) => a.classes.find((c) => c.name === name);

const SRC = [
  "// module ghost (); endmodule",
  "`include \"door/types.svh\"",
  "import door_pkg::*;",
  "import other_pkg::open_t, other_pkg::close_t;",
  "",
  "package door_pkg;",
  "  function automatic int unsigned width(input logic [3:0] code, int extra = 2);",
  "    return code + extra;",
  "  endfunction",
  "endpackage",
  "",
  "interface door_if #(parameter int W = 4) (input logic clk);",
  "  logic open;",
  "endinterface",
  "",
  "module door_ctrl #(",
  "  parameter int Delay = 3,",
  "  parameter type motor_t = logic",
  ") (",
  "  input  logic clk_i,",
  "  output logic open_o",
  ");",
  "  motor_driver #(",
  "    .Delay ( Delay ),",
  "    .T     ( motor_t )",
  "  ) i_motor (",
  "    .clk_i ( clk_i )",
  "  );",
  "  latch i_latch [3:0] (.clk_i(clk_i));",
  "  assign open_o = door_pkg::width(4'd1, 2) > 0;",
  "  always_ff @(posedge clk_i) begin",
  "    if (open_o) $display(\"module fake ();\");",
  "  end",
  "",
  "  function void log_open(string why);",
  "    $display(why);",
  "    helper(1);",
  "  endfunction",
  "",
  "  task automatic wait_open(input int cycles);",
  "    repeat (cycles) @(posedge clk_i);",
  "  endtask",
  "endmodule",
  "",
  "module latch (input logic clk_i);",
  "endmodule",
].join("\n");

describe("SystemVerilog units, functions, instantiations and imports", () => {
  const a = analyze(SRC);

  it("reads modules, interfaces and packages as classes with their extents", () => {
    expect(a.classes.map((c) => [c.name, c.kind ?? "class", c.line, c.endLine])).toEqual([
      ["door_pkg", "class", 6, 10], ["door_if", "interface", 12, 14], ["door_ctrl", "class", 16, 43], ["latch", "class", 45, 46],
    ]);
  });

  it("reads functions and tasks as members with params and return type, never a prototype", () => {
    expect(cls(a, "door_pkg")!.methods.map((m) => [m.name, m.returnType])).toEqual([["width", "int unsigned"]]);
    expect(cls(a, "door_pkg")!.methods[0]!.params).toEqual([
      { name: "code", type: "logic [3:0]", defaultValue: null }, { name: "extra", type: "int", defaultValue: "2" },
    ]);
    expect(cls(a, "door_ctrl")!.methods.map((m) => m.name)).toEqual(["door_ctrl", "log_open", "wait_open"]);
    expect(a.functions.map((f) => f.name).filter((n) => n !== "<setup>")).toEqual([]);
  });

  it("reads instantiations as calls of the module's type, owned by its constructor", () => {
    const ctor = cls(a, "door_ctrl")!.methods[0]!;
    expect(ctor.calls.map((c) => [c.name, c.line])).toEqual([["motor_driver", 23], ["latch", 29], ["door_pkg.width", 30]]);
    const log = cls(a, "door_ctrl")!.methods.find((m) => m.name === "log_open")!;
    expect(log.calls.map((c) => c.name)).toEqual(["helper"]);
  });

  it("reads includes and package imports", () => {
    expect(a.imports.map((i) => [i.source, i.specifiers, i.isNamespace])).toEqual([
      ["door/types.svh", [], false], ["door_pkg", [], true], ["other_pkg", ["open_t", "close_t"], false],
    ]);
  });

  it("reads a long import list in linear time, even one that never ends in a semicolon", () => {
    const list = Array.from({ length: 20000 }, () => "Garage::*").join(", ");
    for (const text of [`import ${list};`, `import ${list}`]) {
      const t0 = Date.now();
      const imports = systemverilogImports(text.split("\n"));
      expect(Date.now() - t0).toBeLessThan(1000);
      expect(imports.length).toBe(text.endsWith(";") ? 1 : 0);
    }
  });

  it("owns .sv and .svh but not .v", () => {
    expect(pluginFor("systemverilog")?.extensions).toEqual([".sv", ".svh"]);
  });

  it("resolves includes up the folders and its include dir, and a package by its declaring file", () => {
    const files = new Set(["rtl/door.sv", "include/door/types.svh", "rtl/pkg/door_pkg.sv"]);
    const ctx = { files, declares: () => false, globImportsOf: () => [], declaredBy: (n: string) => (n === "door_pkg" ? ["rtl/pkg/door_pkg.sv"] : []) };
    expect(resolveSystemVerilogImport("rtl/door.sv", "door/types.svh", undefined, ctx)).toBe("include/door/types.svh");
    expect(resolveSystemVerilogImport("rtl/door.sv", "door_pkg", undefined, ctx)).toBe("rtl/pkg/door_pkg.sv");
    expect(resolveSystemVerilogImport("rtl/door.sv", "ghost_pkg", undefined, ctx)).toBeNull();
  });
});

describe("SystemVerilog instantiation links across files", () => {
  const files: Record<string, string> = {
    "rtl/top.sv": "module top (input logic clk_i);\n  motor_driver #(.Delay(2)) i_motor (.clk_i(clk_i));\nendmodule\n",
    "rtl/motor_driver.sv": "module motor_driver #(parameter int Delay = 1) (input logic clk_i);\nendmodule\n",
    "legacy/old_driver.sv": "module old_driver (input logic clk_i);\nendmodule\n",
  };

  it("links an instantiation to the module of that name", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clarifydoc-sv-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyzeProject({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    const rows = summary.symbolLinks
      .filter((l) => l.sourceFile === "rtl/top.sv")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol}`);
    expect(rows).toEqual(["top.top -motor_driver-> rtl/motor_driver.sv#motor_driver.motor_driver"]);
    await rm(dir, { recursive: true, force: true });
  }, 120_000);
});
