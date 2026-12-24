import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../../../types/analysis.js";
import { analyzeEach, scanFiles as scan } from "../../../core/scan-testkit.js";

const targets = (summary: ProjectAnalysis, from: string, callName: string): string[] =>
  summary.symbolLinks.filter((l) => (l.sourceSymbol === from || l.sourceSymbol.endsWith(`.${from}`)) && l.callName === callName).map((l) => `${l.targetFile}:${l.targetSymbol}:${l.targetLine}`);

describe("a class a function declares", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "club.ts": "export class Club { rename(n: string) { return n; } }\n",
      "use.ts": `import { Club } from "./club";
export function build() {
  class Club { rename(n: string) { return n; } }
  const c = new Club();
  c.rename("x");
}
export function plain() {
  const c = new Club();
  c.rename("y");
}
`,
      "same.ts": `export class Table { sort() { return 1; } }
export function local() {
  class Table { sort() { return 2; } }
  const t = new Table();
  t.sort();
}
export function top() {
  const t = new Table();
  t.sort();
}
`,
    }));
  });
  afterAll(async () => done());

  it("constructs and calls the local class, never the imported namesake", () => {
    expect(targets(summary, "build", "Club")).toEqual(["use.ts:build.Club:3"]);
    expect(targets(summary, "build", "c.rename")).toEqual(["use.ts:build.Club.rename:3"]);
  });
  it("leaves the imported class to a function that declares none", () => {
    expect(targets(summary, "plain", "Club")).toEqual(["club.ts:Club:1"]);
    expect(targets(summary, "plain", "c.rename")).toEqual(["club.ts:Club.rename:1"]);
  });
  it("links the local class inside its function and the top-level namesake outside it", () => {
    expect(targets(summary, "local", "Table")).toEqual(["same.ts:local.Table:3"]);
    expect(targets(summary, "local", "t.sort")).toEqual(["same.ts:local.Table.sort:3"]);
    expect(targets(summary, "top", "Table")).toEqual(["same.ts:Table:1"]);
    expect(targets(summary, "top", "t.sort")).toEqual(["same.ts:Table.sort:1"]);
  });
});

describe("a block's own declarations", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "club.ts": `export class Club { rename(n: string) { return n; } }
export class Other { rename(n: string) { return n; } }
export function save() { return 1; }
`,
      "use.ts": `import { Club, Other, save } from "./club";
const cfg = { save: () => 1 };
function make(): Club { return new Club(); }
export function shadow(v: Other) {
  { let v = make(); v.rename("y"); }
  v.rename("z");
}
export function siblings() {
  { const save = cfg.save; save(); }
  { save(); }
}
export function own() { const save = cfg.save; save(); }
`,
    }));
  });
  afterAll(async () => done());

  it("a block local hides the parameter of its name inside the block, by what its own value states", () => {
    const lines = summary.symbolLinks.filter((l) => l.sourceSymbol === "shadow" && l.callName === "v.rename");
    expect(lines.map((l) => `${l.sourceLine}:${l.targetSymbol}`)).toEqual(["5:Club.rename", "6:Other.rename"]);
  });
  it("a name one block binds does not hide a module function called from a sibling block", () => {
    const calls = summary.symbolLinks.filter((l) => l.sourceSymbol === "siblings" && l.callName === "save");
    expect(calls.map((l) => `${l.sourceLine}:${l.targetFile}`)).toEqual(["10:club.ts"]);
    expect(targets(summary, "own", "save")).toEqual([]);
  });
});

describe("an intersection with an inline object type", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "club.ts": `export class Club { rename(n: string) { return n; } }
export class Named { rename(n: string) { return n; } }
`,
      "use.ts": `import { Club, Named } from "./club";
export function badge(x: Club & { badge: string }) { x.rename("a"); }
export function both(x: Club & Named) { x.rename("a"); }
export function bound<T extends Club>(x: T) { x.rename("a"); }
export function maybe(x: Club | undefined) { x?.rename("a"); }
`,
    }));
  });
  afterAll(async () => done());

  it("types the one named member", () => {
    expect(targets(summary, "badge", "x.rename")).toEqual(["club.ts:Club.rename:1"]);
    expect(targets(summary, "bound", "x.rename")).toEqual(["club.ts:Club.rename:1"]);
    expect(targets(summary, "maybe", "x?.rename")).toEqual(["club.ts:Club.rename:1"]);
  });
  it("links each named member that declares the member (AMBIGUOUS, one per class)", () => {
    expect(targets(summary, "both", "x.rename")).toEqual(["club.ts:Club.rename:1", "club.ts:Named.rename:2"]);
  });
});

describe("an anonymous default export", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "package.json": JSON.stringify({ name: "x", dependencies: { next: "14.0.0", react: "18.0.0" } }),
      "lib/auth.ts": "export function withAuth(handler: any) { return handler; }\n",
      "lib/clubs.ts": "export function loadClubs() { return []; }\n",
      "pages/api/clubs.ts": `import { withAuth } from "../../lib/auth";
import { loadClubs } from "../../lib/clubs";
export default withAuth(async (req: any, res: any) => {
  res.json(await loadClubs());
});
`,
    }));
  });
  afterAll(async () => done());

  it("is the module's default function, so its calls and the route reach it", () => {
    expect(targets(summary, "default", "loadClubs")).toEqual(["lib/clubs.ts:loadClubs:1"]);
    const route = (summary.routeMap ?? []).find((r) => r.path === "/api/clubs");
    expect(route?.handler).toBe("default");
  });
});

describe("a Hono chain exported from one file and mounted in another", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "package.json": JSON.stringify({ name: "x", dependencies: { hono: "4.0.0" } }),
      "src/routes/clubs.ts": `import { Hono } from "hono";
export const clubs = new Hono()
  .get("/", (c) => c.json([]))
  .post("/:id/sign", (c) => c.json({}));
`,
      "src/index.ts": `import { Hono } from "hono";
import { clubs } from "./routes/clubs";
const app = new Hono();
app.route("/clubs", clubs);
export default app;
`,
    }));
  });
  afterAll(async () => done());

  it("keeps the mount prefix on every route", () => {
    expect((summary.routeMap ?? []).map((r) => r.path).sort()).toEqual(["/clubs", "/clubs/:id/sign"]);
  });
});

/** Two classes of one name, each declared in its own function: each function constructs and calls its own. */
describe("classes of one name declared in two functions", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "squad.js": `function kickoff() { return 1; }
function home() {
  class Club { run() { kickoff(); this.train(); } train() { return 1; } }
  const c = new Club();
  c.run();
}
function away() {
  class Club { run() { kickoff(); this.train(); } train() { return 2; } }
  const c = new Club();
  c.train();
}
`,
      "coach.js": `export function coach(x) { x.train(); }
`,
      "bundle.js": `function kickoff() { return 1; }
function home() { class Club { run() { kickoff(); } } return new Club(); } function away() { class Club { run() { kickoff(); } } return new Club(); }
`,
    }));
  });
  afterAll(async () => done());

  it("links each method's calls and each construction to its own class", () => {
    const rows = summary.symbolLinks.filter((l) => l.sourceFile === "squad.js").map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetSymbol}:${l.targetLine} ${l.confidence}`).sort();
    expect(rows).toEqual([
      "away Club -> away.Club:8 EXTRACTED",
      "away c.train -> away.Club.train:8 INFERRED",
      "away.Club.run kickoff -> kickoff:1 EXTRACTED",
      "away.Club.run this.train -> away.Club.train:8 EXTRACTED",
      "home Club -> home.Club:3 EXTRACTED",
      "home c.run -> home.Club.run:3 INFERRED",
      "home.Club.run kickoff -> kickoff:1 EXTRACTED",
      "home.Club.run this.train -> home.Club.train:3 EXTRACTED",
    ]);
  });
  it("leaves a member two classes declare to no name-only guess", () => {
    expect(targets(summary, "coach", "x.train")).toEqual([]);
  });
  it("reports neither of two that start on one line, which would share their members' symbols", async () => {
    expect(summary.symbolLinks.filter((l) => l.sourceFile === "bundle.js" && l.sourceSymbol.includes("Club"))).toEqual([]);
    const [bundle] = await analyzeEach({ "bundle.js": `function home() { class Club { run() { return 1; } } return new Club(); } function away() { class Club { run() { return 2; } } return new Club(); }
` });
    expect(bundle!.classes.map((c) => c.name)).toEqual([]);
  });
});

/** Two local classes of one name whose bases differ: `this.x()` in each walks its own class's base. */
describe("classes of one name in two functions, each over its own base", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "cup.js": `export function home() {
  class Ground { kick() { return 1; } }
  class Club extends Ground { run() { return this.kick(); } }
  return new Club().run();
}
export function away() {
  class Stadium { kick() { return 2; } }
  class Club extends Stadium { run() { return this.kick(); } }
  return new Club().run();
}
`,
      "derby.js": `export function home() {
  class Ground { kick() { return 1; } }
  class Club extends Ground { run() { return this.kick(); } }
  return new Club().run();
}
export function away() {
  class Ground { kick() { return 2; } }
  class Club extends Ground { run() { return super.kick(); } }
  return new Club().run();
}
`,
    }));
  });
  afterAll(async () => done());

  it("walks the base of the class that holds the call", () => {
    const rows = (file: string) => summary.symbolLinks.filter((l) => l.sourceFile === file && /^(this|super)\.kick$/.test(l.callName)).map((l) => `${l.sourceSymbol} -> ${l.targetSymbol}:${l.targetLine}`).sort();
    expect(rows("cup.js")).toEqual(["away.Club.run -> away.Stadium.kick:7", "home.Club.run -> home.Ground.kick:2"]);
    expect(rows("derby.js")).toEqual(["away.Club.run -> away.Ground.kick:7", "home.Club.run -> home.Ground.kick:2"]);
  });
});

/** A top-level class beside two function-local namesakes: a reference by name alone is the top-level one. */
describe("a top-level class beside two local classes of its name", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "league.js": `export class Club {
  run() { return 0; }
  train() { return 0; }
}
export function home() {
  class Club { run() { return this.train(); } train() { return 1; } }
  return new Club().run();
}
export function away() {
  class Club { run() { return this.train(); } train() { return 2; } }
  return new Club().run();
}
export function neutral() {
  const c = new Club();
  return c.run();
}
`,
      "fan.js": `import { Club } from "./league.js";
export function fan() {
  const c = new Club();
  return c.train();
}
`,
      "derbyday.js": `export class Team { train() { return 0; } }
export function home() {
  class Team { train() { return 1; } }
  return new Team().train();
}
`,
      "supporter.js": `import { Team } from "./derbyday.js";
export function supporter() {
  const t = new Team();
  return t.train();
}
`,
    }));
  });
  afterAll(async () => done());

  it("links an import and an in-file construction to the top-level class", () => {
    expect(targets(summary, "fan", "Club")).toEqual(["league.js:Club:1"]);
    expect(targets(summary, "fan", "c.train")).toEqual(["league.js:Club.train:3"]);
    expect(summary.symbolLinks.filter((l) => l.sourceSymbol === "neutral" && l.callName === "c.run").map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`)).toEqual(["Club.run:2 INFERRED"]);
  });
  it("settles no member of a function's own class for a call from outside that function", () => {
    const rows = summary.symbolLinks.filter((l) => l.sourceSymbol === "supporter" && l.callName === "t.train").map((l) => `${l.targetSymbol}:${l.targetLine} ${l.confidence}`);
    expect(rows.filter((r) => !r.endsWith("AMBIGUOUS") && !r.startsWith("Team.train:1 "))).toEqual([]);
  });
});

/** Two classes of one name in the arms of a module-level `if`: no function tells them apart, so neither is reported. */
describe("classes of one name in two module-level blocks", () => {
  it("reports neither", async () => {
    const [garage] = await analyzeEach({
      "garage.js": `let Made;
if (globalThis.fast) {
  class Car { drive() { return this.honk(); } honk() { return 1; } }
  Made = Car;
} else {
  class Car { drive() { return 2; } }
  Made = Car;
}
export class Truck { drive() { return 3; } }
`,
    });
    expect(garage!.classes.map((c) => c.name)).toEqual(["Truck"]);
  });
});

/** `super.x()` in a class expression over a parameter names a base the site does not state. (real-repo FP) */
describe("a super call where no class of the file holds the call", () => {
  it("links no class of the file", async () => {
    const { summary: s, done: end } = await scan({
      "mixin.js": `class League { run() { return 1; } }
class Cup extends League {}
export function withReplay(Base) { return class extends Base { run() { return super.run() + 1; } }; }
`,
    });
    try {
      expect(s.symbolLinks.filter((l) => l.callName === "super.run")).toEqual([]);
    } finally {
      await end();
    }
  });
});

/**
 * `super.x()` in a class expression over a built-in (`class extends window.Engine`) reaches no class another file
 * declares inside a function: a function's own class is no base outside that function. (real-repo FP)
 */
describe("a super call never guesses another file's function-local class", () => {
  it("links no member of a class a test callback declares", async () => {
    const { summary: s, done: end } = await scan({
      "garage.test.ts": `import { Motor } from "./motor";
it("starts the engine", () => {
  class Engine extends Motor {
    ignite = () => new Promise<void>((done) => done());
  }
  return new Engine();
});
it("stops the engine", () => {
  class Engine extends Motor {
    stop = () => 2;
  }
  return new Engine();
});
`,
      "motor.ts": "export class Motor { idle() { return 0; } }\n",
      "pit.spec.ts": `import { test } from "@playwright/test";
test("ignites on the grid", async ({ page }) => {
  await page.addInitScript(() => {
    const Original = window.Engine;
    window.Engine = class extends Original {
      override async ignite() {
        await Promise.all([super.ignite()]);
      }
    };
  });
});
`,
    });
    try {
      expect(s.symbolLinks.filter((l) => l.callName === "super.ignite").map((l) => `${l.targetFile}:${l.targetSymbol}`)).toEqual([]);
    } finally {
      await end();
    }
  });
});
