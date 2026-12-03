import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";

/** Links of `callName` in `use.py`, as `Class.method` targets. */
async function parkTargets(garage: string, use: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "py-global-"));
  try {
    for (const [rel, text] of Object.entries({ "garage.py": garage, "use.py": use })) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    return (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "use.py" && l.callName === "_garage.park").map((l) => l.targetSymbol);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const DEPOT_FIRST = "class Depot:\n    def park(self): ...\n\nclass Garage:\n    def park(self): ...\n";
const GARAGE_FIRST = "class Garage:\n    def park(self): ...\n\nclass Depot:\n    def park(self): ...\n";
const USE_ONE = ["from garage import Garage, Depot", "_garage = None", "", "def init():", "    global _garage", "    _garage = Garage()", "", "def use():", "    _garage.park()", ""].join("\n");
const USE_TWO = ["from garage import Garage, Depot", "_garage = None", "", "def init():", "    global _garage", "    _garage = Garage()", "", "def init_depot():", "    global _garage", "    _garage = Depot()", "", "def use():", "    _garage.park()", ""].join("\n");

describe("a module variable assigned under `global`", () => {
  it("takes the assigned class, whichever class the file declares first", async () => {
    expect(await parkTargets(DEPOT_FIRST, USE_ONE)).toEqual(["Garage.park"]);
    expect(await parkTargets(GARAGE_FIRST, USE_ONE)).toEqual(["Garage.park"]);
  });

  it("links neither class when two functions assign different ones", async () => {
    expect(await parkTargets(DEPOT_FIRST, USE_TWO)).toEqual([]);
    expect(await parkTargets(GARAGE_FIRST, USE_TWO)).toEqual([]);
  });

  it("links neither when the module's own value or a second write states no type", async () => {
    const own = USE_ONE.replace("_garage = None", "_garage = load_garage()");
    expect(await parkTargets(DEPOT_FIRST, own)).toEqual([]);
    const other = USE_ONE.replace("_garage = Garage()", "_garage = build()\n    _garage = Garage()");
    expect(await parkTargets(DEPOT_FIRST, other)).toEqual([]);
  });
});

describe("a bare member name that two classes of one file declare", () => {
  it("is no link by definition order when nothing types the receiver", async () => {
    const use = ["from garage import Garage", "", "def use(thing):", "    _garage.park()", ""].join("\n");
    expect(await parkTargets(DEPOT_FIRST, use)).toEqual([]);
  });
});

/** Targets of the calls named `callName` made from `use.py`, over any files. */
async function targetsOf(files: Record<string, string>, callName: string, strategy?: string): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "py-global-"));
  try {
    for (const [rel, text] of Object.entries(files)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    const summary = await loadReportSummary(join(dir, "out"));
    return (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "use.py" && l.callName === callName && (!strategy || l.strategy === strategy)).map((l) => l.targetSymbol);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("a module variable's other writes", () => {
  it("keeps the module's own class when a function only resets it to None", async () => {
    const use = ["from garage import Garage", "_garage = Garage()", "", "def reset():", "    global _garage", "    _garage = None", "", "def use():", "    _garage.park()", ""].join("\n");
    expect(await parkTargets(DEPOT_FIRST, use)).toEqual(["Garage.park"]);
  });

  it("types the variable whichever of the module's functions comes first", async () => {
    const use = ["from garage import Garage", "_garage = None", "", "def use():", "    _garage.park()", "", "def init():", "    global _garage", "    _garage = Garage()", ""].join("\n");
    expect(await parkTargets(DEPOT_FIRST, use)).toEqual(["Garage.park"]);
  });
});

describe("the bare-name guard on an imported head", () => {
  const two = "class Depot:\n    def relegated(self): ...\n\nclass Garage:\n    def relegated(self): ...\n\ndef club(): ...\n";
  it("gives no deep-qualified link for a three-part call through an imported name", async () => {
    const use = ["from garage import club", "", "def use():", "    club.league.relegated()", ""].join("\n");
    expect(await targetsOf({ "garage.py": two, "use.py": use }, "club.league.relegated", "deep-qualified")).toEqual([]);
  });

  it("still links when the one class declaring the name is the target", async () => {
    const one = "class Depot:\n    def kickoff(self): ...\n\nclass Garage:\n    def relegated(self): ...\n\ndef club(): ...\n";
    const use = ["from garage import club", "", "def use():", "    club.relegated()", ""].join("\n");
    expect(await targetsOf({ "garage.py": one, "use.py": use }, "club.relegated")).toEqual(["Garage.relegated"]);
  });
});

describe("the bare-name guard when the head is one of the declaring classes", () => {
  it("links the head class's member, not the first declarer's", async () => {
    const use = ["from garage import Garage", "", "def use():", "    Garage.instance().park()", ""].join("\n");
    const got = await targetsOf({ "garage.py": DEPOT_FIRST, "use.py": use }, "Garage.instance().park");
    expect(got.filter((t) => t.endsWith(".park"))).toEqual(["Garage.park"]);
  });
});
