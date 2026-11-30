import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

/** An import cycle is critical only when it can fail while its modules load (E-378). Five cycles must stay critical: the suggestions list at most five. */
const FILES: Record<string, string> = {
  // JS, safe: each side reads the other's name only inside a function body.
  "js-safe/match.js": `import { referee } from "./referee.js";\nexport function kickoff() { return referee(); }\n`,
  "js-safe/referee.js": `import { whistle } from "./match.js";\nexport function referee() { return whistle(); }\n`,
  // JS, can fail: `extends` reads the imported class while the module loads.
  "js-extends/player.js": `import { Striker } from "./squad.js";\nexport class Player { make() { return new Striker(); } }\n`,
  "js-extends/squad.js": `import { Player } from "./player.js";\nexport class Striker extends Player {}\n`,
  // JS, can fail: a top-level call, and a top-level helper that is run at load and reads the name.
  "js-call/club.js": `import { stadium } from "./stadium.js";\nexport const ground = stadium();\nexport function club() { return 1; }\n`,
  "js-call/stadium.js": `import { club } from "./club.js";\nexport function stadium() { return club(); }\n`,
  "js-helper/league.js": `import { fixture } from "./fixture.js";\nfunction init() { return fixture(); }\nexport const table = init();\nexport function league() { return 1; }\n`,
  "js-helper/fixture.js": `import { league } from "./league.js";\nexport function fixture() { return league(); }\n`,
  // Python, guarded: the import that closes the cycle is optional.
  "py-guard/pitch.py": `try:\n    from lineup import substitute\nexcept ImportError:\n    substitute = None\n\ndef pitch():\n    return 1\n`,
  "py-guard/lineup.py": `from pitch import pitch\n\ndef substitute():\n    return pitch()\n`,
  // Python, can fail: `from` imports at the top of both modules, one calls at load.
  "py-call/transfer.py": `from scout import scout\n\nFEE = scout()\n\ndef transfer():\n    return 1\n`,
  "py-call/scout.py": `from transfer import transfer\n\ndef scout():\n    return transfer()\n`,
  // Python, safe: plain `import` of the module, used only inside functions; and a function-local import.
  "py-module/trainer.py": `import drill\n\ndef trainer():\n    return drill.drill()\n`,
  "py-module/drill.py": `def drill():\n    from trainer import trainer\n    return trainer()\n`,
  // Python, can fail: a plain `import` whose module is read at load.
  "py-module-load/coach.py": `import tactic\n\nPLAN = tactic.tactic()\n\ndef coach():\n    return 1\n`,
  "py-module-load/tactic.py": `import coach\n\ndef tactic():\n    return coach.coach()\n`,
};

describe("import cycles that cannot fail at load", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-load-safe-"));
    for (const [rel, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const critical = (a: string, b: string) =>
    (summary.suggestions ?? []).some((s) => s.priority === "critical" && s.message.startsWith("Circular dependency") && s.message.includes(a) && s.message.includes(b));
  const late = (from: string, to: string) => !!summary.lateReadEdges?.[from]?.includes(to);
  const safe = (from: string, to: string) => !!summary.loadSafeEdges?.[from]?.includes(to);

  it("does not raise a JS cycle whose names are read only inside functions", () => {
    expect(critical("match.js", "referee.js")).toBe(false);
    expect(late("js-safe/match.js", "js-safe/referee.js")).toBe(true);
    expect(late("js-safe/referee.js", "js-safe/match.js")).toBe(true);
  });
  it("keeps a JS cycle closed by `extends`", () => expect(critical("player.js", "squad.js")).toBe(true));
  it("keeps a JS cycle with a top-level call, direct or through a helper run at load", () => {
    expect(critical("club.js", "stadium.js")).toBe(true);
    expect(critical("league.js", "fixture.js")).toBe(true);
  });
  it("does not raise a Python cycle closed by an `except ImportError` import", () => {
    expect(critical("pitch.py", "lineup.py")).toBe(false);
    expect(safe("py-guard/pitch.py", "py-guard/lineup.py")).toBe(true);
    // The import stays an import and its call still links.
    expect(summary.symbolLinks.some((l) => l.sourceFile === "py-guard/lineup.py" && l.targetFile === "py-guard/pitch.py")).toBe(true);
  });
  it("keeps a Python `from` import cycle with a top-level call", () => expect(critical("transfer.py", "scout.py")).toBe(true));
  it("does not raise a Python cycle of module imports read only in functions", () => expect(critical("trainer.py", "drill.py")).toBe(false));
  it("keeps a JS cycle with one edge that reads at load and one that does not", () => {
    expect(late("js-extends/player.js", "js-extends/squad.js")).toBe(true);
    expect(late("js-extends/squad.js", "js-extends/player.js")).toBe(false);
  });
  it("keeps a Python module-import cycle whose module is read at load", () => expect(critical("coach.py", "tactic.py")).toBe(true));
});

/** A second project: the suggestions list at most five critical cycles, so these cases cannot share the first one. */
const CALLBACK_FILES: Record<string, string> = {
  // Can fail: the callback of a top-level `.map` runs at load; and an object method the top level calls.
  "js-map/roster.js": `import { makePlayer } from "./player.js";\nexport const SQUAD = ["a", "b"].map((n) => makePlayer(n));\nexport function roster() { return 1; }\n`,
  "js-map/player.js": `import { roster } from "./roster.js";\nexport function makePlayer(n) { return roster() + n; }\n`,
  "js-object/bench.js": `import { sub } from "./sub.js";\nconst api = { load() { return sub(); } };\napi.load();\nexport function bench() { return 1; }\n`,
  "js-object/sub.js": `import { bench } from "./bench.js";\nexport function sub() { return bench(); }\n`,
  // Safe: the callback sits in a function nothing runs at load.
  "js-unused/kit.js": `import { boot } from "./shirt.js";\nfunction later() { return [1].map((n) => boot(n)); }\nexport function kit() { return later; }\n`,
  "js-unused/shirt.js": `import { kit } from "./kit.js";\nexport function boot() { return kit(); }\n`,
};

describe("import cycles through callbacks and object methods (JS)", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "cd-load-callback-"));
    for (const [rel, text] of Object.entries(CALLBACK_FILES)) {
      await mkdir(dirname(join(dir, "repo", rel)), { recursive: true });
      await writeFile(join(dir, "repo", rel), text);
    }
    await analyze({ projectRoot: join(dir, "repo"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 180_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const critical = (a: string, b: string) =>
    (summary.suggestions ?? []).some((s) => s.priority === "critical" && s.message.startsWith("Circular dependency") && s.message.includes(a) && s.message.includes(b));

  it("keeps a cycle whose name is read in a top-level `.map` callback or an object method called at load", () => {
    expect(critical("roster.js", "player.js")).toBe(true);
    expect(critical("bench.js", "sub.js")).toBe(true);
  });
  it("does not raise a cycle whose callback sits in a function nothing runs at load", () => expect(critical("kit.js", "shirt.js")).toBe(false));
});
