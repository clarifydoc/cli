import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { analyze as analyzeProject } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

// The C and assembler fixture project: what must link, and the decoys that must stay unlinked. Its README lists both.
const fixture = resolve(__dirname, "../../../../test-fixtures/sample-asm-league");

describe("test-fixtures/sample-asm-league", () => {
  let dir = "";
  let rows: string[] = [];
  let files: string[] = [];

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-asm-"));
    const root = join(dir, "src");
    await cp(fixture, root, { recursive: true, dereference: true });
    // An `.inc` PHP includes stays PHP's; one nothing includes is no PHP either.
    await mkdir(join(root, "web"));
    await writeFile(join(root, "web/index.php"), "<?php\ninclude 'squad.inc';\nloadPlayers();\n");
    await writeFile(join(root, "web/squad.inc"), "<?php\nfunction loadPlayers() { return []; }\n");
    await writeFile(join(root, "inc/unused.inc"), "unused proc near\nunused endp\n");
    await analyzeProject({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    files = summary.files as unknown as string[];
    rows = summary.symbolLinks.map((l) => `${l.sourceFile}#${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol} ${l.confidence}${l.relation === "passes" ? " passes" : ""}${l.viaMacro ? ` via ${l.viaMacro}` : ""}`).sort();
  }, 60_000);
  afterAll(() => rm(dir, { recursive: true, force: true }));

  const from = (file: string) => rows.filter((r) => r.startsWith(`${file}#`));

  it("links C to the assembler of its program and to a library, and to nothing it cannot reach", () => {
    expect(from("match/match.c")).toEqual([
      "match/match.c#playMatch -Referee-> match/kick.asm#Referee INFERRED",
      "match/match.c#playMatch -drillTeam-> training/drill.asm#drillTeam AMBIGUOUS",
      "match/match.c#playMatch -kickOff-> match/kick.asm#kickOff INFERRED",
    ]);
  });

  it("links assembler to its file, its include, C and another program's export", () => {
    expect(from("match/kick.asm")).toEqual([
      "match/kick.asm#Referee -scoreGoal-> match/match.c#scoreGoal INFERRED",
      "match/kick.asm#Referee -warmDown-> match/kick.asm#warmDown EXTRACTED passes",
      "match/kick.asm#finalWhistle -warmDown-> match/kick.asm#warmDown EXTRACTED",
      "match/kick.asm#kickOff -BlowWhistle-> whistle/whistle.asm#BlowWhistle INFERRED",
      "match/kick.asm#kickOff -_shoutLoud-> match/match.c#shoutLoud INFERRED",
      "match/kick.asm#kickOff -finalWhistle-> match/kick.asm#finalWhistle EXTRACTED",
      "match/kick.asm#kickOff -passBall-> inc/ball.inc#PASSBALL INFERRED",
    ]);
  });

  it("links a call through a table and one a macro makes, and nothing a decoy names", () => {
    expect(from("match/tactics.asm")).toEqual([
      "match/tactics.asm#openGame -_shoutLoud-> match/match.c#shoutLoud INFERRED via cheer",
      "match/tactics.asm#openGame -captain-> match/tactics.asm#captain INFERRED via markPlayer",
      "match/tactics.asm#openGame -defenceOrders-> match/tactics.asm#defenceOrders INFERRED via markPlayer",
      "match/tactics.asm#playTactics -halfTime-> match/tactics.asm#halfTime INFERRED",
      "match/tactics.asm#playTactics -openGame-> match/tactics.asm#openGame INFERRED",
      "match/tactics.asm#playTactics -passLong-> match/passing.asm#passLong INFERRED",
    ]);
  });

  it("names the system service an interrupt calls, where one value reaches it", async () => {
    const { functions } = JSON.parse(await readFile(join(dir, "out", "match/tactics.asm.json"), "utf8"));
    expect(functions.find((f: { name: string }) => f.name === "readLineUp").calls.map((c: { name: string; line: number }) => [c.name, c.line])).toEqual([["int 21h/3Dh open file", 56]]);
  });

  it("lists the services in the summary, by the procedure that asks for them", async () => {
    const { systemCalls, files: paths } = JSON.parse(await readFile(join(dir, "out", "project-summary.json"), "utf8"));
    expect(systemCalls.map((s: { file: string; symbol: string; symbolLine: number; name: string; lines: number[] }) => ({ ...s, file: paths?.[s.file] ?? s.file }))).toEqual([
      { file: "match/tactics.asm", symbol: "readLineUp", symbolLine: 53, name: "int 21h/3Dh open file", lines: [56] },
    ]);
  });

  it("leaves a name two equally near folders define unlinked", () => {
    expect(from("training/drill.asm")).toEqual(["training/drill.asm#drillTeam -stretch-> training/drill.asm#stretch EXTRACTED"]);
  });

  it("links a service across drivers", () => {
    expect(from("vxd/league.asm")).toEqual([
      "vxd/league.asm#League_Control -OnKickOff-> vxd/league.asm#OnKickOff EXTRACTED",
      "vxd/league.asm#OnKickOff -Get_League_Table-> vxd/table/table.asm#Get_League_Table INFERRED",
    ]);
  });

  it("reads an .inc in the language of the file that includes it, and none that nothing includes", async () => {
    const incs = files.filter((f) => f.endsWith(".inc")).sort();
    const languages = await Promise.all(incs.map(async (f) => JSON.parse(await readFile(join(dir, "out", `${f}.json`), "utf8")).language));
    expect(incs.map((f, i) => `${f} ${languages[i]}`)).toEqual(["inc/ball.inc asm", "inc/moves.inc asm", "web/squad.inc php"]);
  });
});
