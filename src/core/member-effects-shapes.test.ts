import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";
import { writersText } from "../mcp/tools/member-effects.js";

/**
 * Member reads, writes and throws per shape, each beside the decoy that must state nothing: an assignment target is no
 * read, a comparison is no write, a type name or a named argument is no read, a value named like a class is no class,
 * and a transitive throw sits at the caller's own call site.
 */
describe("member effects, shapes and decoys", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-member-shapes-"));
    for (const d of ["kt", "vb", "pas", "fs", "cs/a", "cs/b", "cs/c", "cs/d", "cs/e", "lua", "ts", "tt", "test", "swift", "py", "dart/lib", "go/garage"]) await mkdir(join(dir, d), { recursive: true });
    await writeFile(join(dir, "kt", "Club.kt"), [
      "class Club(var name: String, var score: Int) {",
      "  fun rename(n: String) { name = n }",
      "  fun bump() { score += 1 }",
      "  fun copyOf(): Club { return Club(name = \"x\", score = 0) }",
      "  fun title(): String { return name }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "vb", "Club.vb"), [
      "Public Class Club",
      "  Public Property Count As Integer",
      "  Public Function IsEmpty() As Boolean",
      "    If Me.Count = 0 Then",
      "      Return True",
      "    End If",
      "    Return False",
      "  End Function",
      "  Public Sub Reset()",
      "    Me.Count = 5",
      "  End Sub",
      "  Public Sub Clear(ByVal force As Boolean)",
      "    If force Then Me.Count = 0",
      "  End Sub",
      "End Class",
    ].join("\n"));
    await writeFile(join(dir, "pas", "Club.pas"), [
      "unit Club;", "interface", "type", "  TClub = class", "  private", "    FName: string;", "  public",
      "    procedure Rename(const N: string);", "    function Unnamed: Boolean;", "  end;", "implementation",
      "procedure TClub.Rename(const N: string);", "begin", "  Self.FName := N;", "end;",
      "function TClub.Unnamed: Boolean;", "begin", "  Result := Self.FName = '';", "end;", "end.",
    ].join("\n"));
    await writeFile(join(dir, "fs", "Club.fs"), [
      "module League",
      "exception ClubClosed of string",
      "type Club() =",
      "  member val Name = \"\" with get, set",
      "  member this.Rename(n: string) =",
      "    this.Name <- n",
      "  member this.Title() =",
      "    this.Name",
      "  member this.Fail() =",
      "    try raise (ClubClosed \"x\")",
      "    with ex -> raise ex",
    ].join("\n"));
    await writeFile(join(dir, "cs", "a", "Club.cs"), [
      "namespace League {",
      "public partial class Club { public int Score { get; set; } }",
      "public class Player {",
      "  private int count;",
      "  public Club Club { get; set; }",
      "  public void Join() { var c = new Club(); Club x = c; var t = typeof(Club); }",
      "  public Club Current() { return Club; }",
      "  public void Tally(System.Collections.Generic.List<int> l) { Foo(count: 1); l.ForEach(count => Bar(count)); }",
      "  void Foo(int count) {}",
      "  void Bar(int n) {}",
      "}",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "cs", "b", "Club.Season.cs"), [
      "namespace League {",
      "public partial class Club { public void Reset() {} }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "cs", "c", "Referee.cs"), [
      "namespace League {",
      "public class Referee { public void Mark(Club c) { c.Score = 1; } }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "cs", "d", "Club.cs"), [
      "namespace Cup {",
      "public partial class Club { public int Score { get; set; } }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "cs", "e", "Steward.cs"), [
      "using Cup;",
      "namespace League {",
      "public class Steward { public void Mark(Club c) { c.Score = 2; } }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "lua", "club.lua"), [
      "local Club = {}",
      "Club.__index = Club",
      "function Club.new()",
      "  local self = setmetatable({}, Club)",
      "  self.score = 0",
      "  return self",
      "end",
      "function Club:win()",
      "  self.score = self.score + 1",
      "end",
      "return Club",
    ].join("\n"));
    await writeFile(join(dir, "ts", "club.ts"), [
      "export class Club {",
      "  static count = 0;",
      "  name = 'c';",
      "  rename(x: { name: string }): void { ({ name: this.name } = x); }",
      "}",
      "export class Settings { port = 1; }",
      "export function load(): any { return {}; }",
      "export function total(): number { return Club.count; }",
      "export function bump(): void { Club.count = 1; }",
      "export function use(): number { const Settings = load(); return Settings.port; }",
    ].join("\n"));
    await writeFile(join(dir, "tt", "a.ts"), [
      "export class Closed extends Error {}",
      "export function deep(): void {",
      "  // padding", "  // padding", "  // padding", "  // padding", "  // padding", "  // padding",
      "  throw new Closed();",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "tt", "b.ts"), [
      "import { Closed, deep } from './a';",
      "export function outer(): void { deep(); }",
      "export function both(): void {",
      "  deep();",
      "  throw new Closed();",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "test", "a.test.ts"), [
      "import { deep } from '../tt/a';",
      "export function check(): void { deep(); }",
    ].join("\n"));
    await writeFile(join(dir, "swift", "Club.swift"), [
      "enum ClubError: Error { case Closed }",
      "struct Club {",
      "  func close() throws { throw ClubError.Closed }",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "py", "club.py"), [
      "class Club:",
      "    pass",
      "",
      "def find():",
      "    raise Club.DoesNotExist()",
    ].join("\n"));
    await writeFile(join(dir, "dart", "pubspec.yaml"), "name: league\n");
    await writeFile(join(dir, "dart", "lib", "club.dart"), [
      "class Club {",
      "  final String name;",
      "  Club({required this.name});",
      "  String title() => this.name;",
      "}",
    ].join("\n"));
    await writeFile(join(dir, "go", "go.mod"), "module example.com/league\n");
    await writeFile(join(dir, "go", "garage", "garage.go"), [
      "package garage",
      "",
      "type Store struct {",
      "\tSize int",
      "}",
      "",
      "var db *Store",
      "",
      "func Connect(c *Store) {",
      "\tdb = c",
      "}",
      "",
      "func Grow() {",
      "\tdb.Size = 2",
      "}",
    ].join("\n"));
    const out = join(dir, "out");
    await analyze({ projectRoot: dir, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
    summary = (await loadReportSummary(out)) as ProjectAnalysis;
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const rows = (list: Array<{ file: string; function: string; member: string; line: number }> | undefined, prefix: string): string[] =>
    (list ?? []).filter((r) => r.file.startsWith(prefix)).map((r) => `${r.function} ${r.member}:${r.line}`).sort();

  it("Kotlin: a plain `=` target and a named argument are no read; `+=` and a return are", () => {
    expect(rows(summary.fieldReads, "kt/")).toEqual(["Club.bump score:3", "Club.title name:5"]);
    expect(rows(summary.fieldWrites, "kt/")).toEqual(["Club.bump score:3", "Club.rename name:2"]);
  });

  it("VB: `=` in an expression compares and reads; at a statement's start (or after `Then`) it writes", () => {
    expect(rows(summary.fieldReads, "vb/")).toEqual(["Club.IsEmpty Count:4"]);
    expect(rows(summary.fieldWrites, "vb/")).toEqual(["Club.Clear Count:13", "Club.Reset Count:10"]);
  });

  it("Pascal: a `:=` target is no read; `=` compares and reads", () => {
    expect(rows(summary.fieldWrites, "pas/")).toEqual(["TClub.Rename FName:14"]);
    expect(rows(summary.fieldReads, "pas/")).toEqual(["TClub.Unnamed FName:18"]);
  });

  it("F#: a `<-` target is no read, and `raise ex` names no type", () => {
    expect(rows(summary.fieldWrites, "fs/")).toEqual(["Club.Rename Name:6"]);
    expect(rows(summary.fieldReads, "fs/")).toEqual(["Club.Title Name:8"]);
    expect((summary.thrownTypes ?? []).filter((t) => t.file.startsWith("fs/")).map((t) => t.type)).toEqual(["ClubClosed"]);
  });

  it("C#: a type name, a named argument and a lambda parameter are no read of a namesake member", () => {
    expect(rows(summary.fieldReads, "cs/a/")).toEqual(["Player.Current Club:7"]);
  });

  it("C#: a partial class of one namespace split across directories takes a typed receiver's write", () => {
    expect((summary.fieldWrites ?? []).filter((w) => w.file === "cs/c/Referee.cs").map((w) => `${w.class} ${w.classFile} ${w.member}`)).toEqual(["Club cs/a/Club.cs Score"]);
    // `using Cup` puts another namespace's partial `Club` in reach too: two types, so the write names neither.
    expect((summary.fieldWrites ?? []).filter((w) => w.file === "cs/e/Steward.cs")).toEqual([]);
  });

  it("Lua: a table class's method writes and reads the field its constructor sets", () => {
    expect(rows(summary.fieldWrites, "lua/")).toEqual(["Club.win score:9"]);
    expect(rows(summary.fieldReads, "lua/")).toEqual(["Club.win score:9"]);
  });

  it("TypeScript: a static member by its class's name, a destructuring write, and a local value named like a class is no class", () => {
    expect(rows(summary.fieldReads, "ts/")).toEqual(["total count:8"]);
    expect(rows(summary.fieldWrites, "ts/")).toEqual(["Club.rename name:4", "bump count:9"]);
  });

  it("transitive throws sit at the caller's call site, skip a type thrown directly, and never reach a test or an import reference", () => {
    const via = (summary.thrownTypes ?? []).filter((t) => t.transitive).map((t) => `${t.file} ${t.function}:${t.line} ${t.type}`);
    expect(via).toEqual(["tt/b.ts outer:2 Closed"]);
  });

  it("Swift: an enum case keeps its written path, binds to its enum, and answers a writers query for the enum", () => {
    const row = (summary.thrownTypes ?? []).find((t) => t.file === "swift/Club.swift");
    expect(row).toMatchObject({ type: "ClubError.Closed", caseOf: "ClubError", classFile: "swift/Club.swift" });
    expect(writersText(summary, "ClubError", 20)).toContain("Club.close");
  });

  it("Dart: a constructor's initializing formal declares the field and reads nothing", () => {
    expect(rows(summary.fieldReads, "dart/")).toEqual(["Club.title name:4"]);
  });

  it("Go: a typed package variable types its fields, and its own bare assignment stays a package write", () => {
    expect((summary.fieldWrites ?? []).filter((w) => w.file.startsWith("go/")).map((w) => `${w.function} ${w.class}.${w.member} ${w.via}`).sort())
      .toEqual(["Connect garage.db package", "Grow Store.Size typed"]);
  });

  it("a dotted throw no plugin marks as a member never binds to its qualifier", () => {
    const row = (summary.thrownTypes ?? []).find((t) => t.file === "py/club.py");
    expect(row?.type).toBe("Club.DoesNotExist");
    expect(row?.classFile).toBeUndefined();
  });
});
