/**
 * Pascal pointer types: `PCar = ^TCar` is stated as a type alias, so a member call through a value of the pointer
 * type (`Node.Parent.SetFirstChild(Node)`) reaches the record's method (real-repo FP shape: a tree whose node
 * methods were reached only by a unique-name guess).
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeUnits(units: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "pascal-alias-"));
  const out = await mkdtemp(join(tmpdir(), "pascal-alias-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(units)) {
    await writeFile(join(root, rel), src);
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "pascal" },
      frameworkIds: [],
      projectId: "root",
      outputOpts: { outputDir: out, pretty: false },
      verbose: false,
      projectRoot: root,
      tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

const TYPES = `unit Garage.Types;
interface
type
  PCar = ^TCar;
  TMotor = TEngine;
  PCount = ^Integer;
  TCar = packed record
    Parent: PCar;
    FirstChild: PCar;
    procedure SetFirstChild(const pFirstChild: PCar); inline;
    procedure SetParent(const pParent: PCar); inline;
  end;
implementation
procedure TCar.SetFirstChild(const pFirstChild: PCar);
begin
  FirstChild := pFirstChild;
end;
procedure TCar.SetParent(const pParent: PCar);
begin
  Parent := pParent;
end;
end.
`;

const DECOY = `unit Paddock.Types;
interface
type
  TBike = record
    procedure SetFirstChild(const pFirstChild: Pointer);
  end;
implementation
procedure TBike.SetFirstChild(const pFirstChild: Pointer);
begin
end;
end.
`;

const TREE = `unit Garage.Tree;
interface
uses Garage.Types;
type
  TGarage = class;
  TGarage = class
  public
    procedure Connect(Node: PCar; Destination: PCar; Target: TGarage);
  end;
implementation
procedure TGarage.Connect(Node: PCar; Destination: PCar; Target: TGarage);
begin
  with Target do
  begin
    Node.SetParent(Destination);
    if Node.Parent = nil then
      Node.Parent.SetFirstChild(Node);
  end;
end;
end.
`;

describe("Pascal pointer type aliases", () => {
  it("states `PCar = ^TCar` and `TMotor = TEngine` as aliases, never a builtin target", async () => {
    const [types] = await analyzeUnits({ "Garage.Types.pas": TYPES });
    expect(types!.typeAliases).toEqual([
      { name: "PCar", type: "TCar", line: 4 },
      { name: "TMotor", type: "TEngine", line: 5 },
    ]);
  });

  it("links a member call through the pointer type to the record's method, never a namesake record's", async () => {
    const links = buildSymbolLinks(await analyzeUnits({ "Garage.Types.pas": TYPES, "Paddock.Types.pas": DECOY, "Garage.Tree.pas": TREE }))
      .filter((l) => l.sourceFile === "Garage.Tree.pas" && l.relation === "calls")
      .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
      .sort();
    expect(links).toEqual([
      "Node.Parent.SetFirstChild -> Garage.Types.pas::TCar.SetFirstChild",
      "Node.SetParent -> Garage.Types.pas::TCar.SetParent",
    ]);
  });
});
