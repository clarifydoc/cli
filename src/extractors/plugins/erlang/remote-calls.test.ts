/**
 * An Erlang `module:function(...)` call links to the function in the file that declares `-module(module)`, a
 * clause written on one line records its calls, and a common-test suite's call makes the module tested.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import { fileTestVerdict, testVerdictContext } from "../../../core/test-functions.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { FileAnalysis, ProjectAnalysis } from "../../../types/analysis.js";

const files: Record<string, string> = {
  "src/club.erl": `-module(club).
-export([park/0, scrap/0]).
park() ->
    ok.
scrap() ->
    ok.
`,
  "src/garage.erl": `-module(garage).
-export([open/0, ghost/0, shed/0, tune/0]).
-define(SERVER, club).
open() ->
    club:park().
ghost() ->
    club:missing().
shed() ->
    ?SERVER:park(),
    lists:map(fun(X) -> X end, []).
tune() ->
    ?MODULE:warm().
warm() -> ok.
`,
  "src/pitch.erl": `-module(pitch).
-export([mow/0, park/0, scrub/1]).
mow() -> club:park().
park() -> ok.
scrub(Mod) when is_atom(Mod) -> Mod:park().
`,
  "src/depot.erl": `-module(depot).
-export([open/0, close/0, push/0]).
open() -> ok.
close() -> ok.
push() -> ok.
`,
  "src/yard.erl": `-module(yard).
-export([run/0]).
run() ->
    depot:open(),
    depot:close(),
    depot:push(),
    lists:map(fun(X) -> X end, []).
`,
  "apps/a/src/shared.erl": "-module(shared).\n-export([park/0, only_a/0]).\npark() -> ok.\nonly_a() -> ok.\n",
  "apps/b/src/shared.erl": "-module(shared).\n-export([park/0, only_b/0]).\npark() -> ok.\nonly_b() -> ok.\n",
  "apps/c/src/user.erl": "-module(user).\n-export([x/0, y/0]).\nx() -> shared:park().\ny() -> shared:only_b().\n",
  "test/club_SUITE.erl": `-module(club_SUITE).
-export([all/0, parks/1]).
all() -> [parks].
parks(_Config) -> club:park().
`,
};

let dir = "";
let summary: ProjectAnalysis;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "clarifydoc-erlang-remote-"));
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, "app", rel)), { recursive: true });
    await writeFile(join(dir, "app", rel), text);
  }
  await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
  summary = await loadReportSummary(join(dir, "out"));
}, 180_000);
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const from = (file: string, symbol: string) => summary.symbolLinks
  .filter((l) => l.sourceFile === file && l.sourceSymbol.endsWith(symbol) && l.strategy !== "reference")
  .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
  .sort();

async function verdictOf(path: string): Promise<{ state: string; basis: string[] }> {
  const file = JSON.parse(await readFile(join(dir, "out", `${path}.json`), "utf-8")) as FileAnalysis;
  const v = fileTestVerdict(summary, path, file, testVerdictContext(summary));
  return { state: v.state, basis: v.basis };
}

describe("Erlang calls across modules", () => {
  it("links `club:park()` to the function of the file declaring the module, on one line or several", () => {
    expect(from("src/garage.erl", "open")).toEqual(["club.park -> src/club.erl::club.park"]);
    expect(from("src/pitch.erl", "mow")).toEqual(["club.park -> src/club.erl::club.park"]);
  });

  it("leaves a function the module does not declare, a stdlib module, a macro module and a variable module unlinked", () => {
    expect(from("src/garage.erl", "ghost")).toEqual([]);
    expect(from("src/garage.erl", "shed")).toEqual([]);
    expect(from("src/pitch.erl", "scrub")).toEqual([]);
  });

  it("never reaches the namesake `park` of another module for a call that names a module", () => {
    expect(summary.symbolLinks.filter((l) => l.targetFile === "src/pitch.erl" && l.targetSymbol.endsWith("park"))).toEqual([]);
  });

  it("reads `?MODULE:f()` as a call of the file's own function", () => {
    expect(from("src/garage.erl", "tune")).toEqual(["warm -> src/garage.erl::garage.warm"]);
  });

  it("makes the module a suite calls tested, and the one it does not call untested", async () => {
    expect(from("test/club_SUITE.erl", "parks")).toEqual(["club.park -> src/club.erl::club.park"]);
    expect((await verdictOf("src/club.erl")).state).toBe("tested");
    expect((await verdictOf("src/garage.erl")).state).toBe("untested");
  });
});

describe("Erlang calls the shared stop-list and twin modules must not hide", () => {
  it("links a project module's `open`, `close` and `push`, and still leaves `lists:map` unlinked", () => {
    expect(from("src/yard.erl", "run")).toEqual([
      "depot.close -> src/depot.erl::depot.close",
      "depot.open -> src/depot.erl::depot.open",
      "depot.push -> src/depot.erl::depot.push",
    ]);
  });

  it("marks a call AMBIGUOUS when two modules of one name are as near, and links the one that declares the function", () => {
    const at = (symbol: string) => summary.symbolLinks.filter((l) => l.sourceFile === "apps/c/src/user.erl" && l.sourceSymbol.endsWith(symbol));
    expect(at("x").map((l) => [l.confidence, l.targetFile])).toEqual([["AMBIGUOUS", "apps/a/src/shared.erl"]]);
    expect(at("y").map((l) => [l.confidence, l.targetFile])).toEqual([["INFERRED", "apps/b/src/shared.erl"]]);
  });
});

describe("Erlang clause bodies on one line", () => {
  const callsOf = (src: string, name: string) => {
    const a = extractWithRegex(src, "x.erl", "erlang");
    const fn = [...a.functions, ...a.classes.flatMap((c) => c.methods)].find((f) => f.name === name)!;
    return fn.calls.map((c) => c.name);
  };

  it("records the calls after the arrow, past a guard, and none from a comment", () => {
    const src = "-module(x).\nmow() -> club:park().\nroll(N) when is_integer(N), N > 0 -> club:tow(N).\nidle() -> ok. % club:ghost()\nlong() ->\n    club:park().\n";
    expect(callsOf(src, "mow")).toEqual(["club.park"]);
    expect(callsOf(src, "roll")).toEqual(["club.tow"]);
    expect(callsOf(src, "idle")).toEqual([]);
    expect(callsOf(src, "long")).toEqual(["club.park"]);
  });

  it("reads past a character literal, a string and a quoted atom before the arrow", () => {
    const src = "-module(x).\ntok($() -> club:start();\ntok($)) -> club:stop().\npct(\"100%\") -> club:start().\nfmt(X) when X =/= \"a->b\" -> club:stop().\natom('a%b') -> club:start().\n";
    const a = extractWithRegex(src, "x.erl", "erlang");
    const fns = [...a.functions, ...a.classes.flatMap((c) => c.methods)];
    expect(fns.map((f) => [f.name, f.calls.map((c) => c.name)])).toEqual([
      ["tok", ["club.start"]], ["tok", ["club.stop"]], ["pct", ["club.start"]], ["fmt", ["club.stop"]], ["atom", ["club.start"]],
    ]);
  });

  it("reads a line of repeated `a@` once", () => {
    const src = `-module(x).\nf() -> ${"a@".repeat(60_000)}:g().\n`;
    const t = Date.now();
    extractWithRegex(src, "x.erl", "erlang");
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
