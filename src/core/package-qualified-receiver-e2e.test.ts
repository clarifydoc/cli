import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { join } from "path";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles } from "./scan-testkit.js";

/**
 * A call on a local, parameter or field whose type is written through its namespace or package
 * (`League.Scouting.Scout s`, `com.example.league.Scout s`) reaches that namespace's class, never a namesake
 * of another namespace.
 */
async function scan(files: Record<string, string>): Promise<{ summary: ProjectAnalysis; done: () => Promise<void> }> {
  return scanFiles(files, { rootName: "app", stableOutput: true });
}

const rows = (summary: ProjectAnalysis, call: RegExp): string[] =>
  (summary.symbolLinks ?? []).filter((l) => call.test(l.callName)).map((l) => `${l.sourceFile}:${l.sourceLine} ${l.callName} -> ${l.targetFile}`).sort();

describe("C# receiver typed with its namespace", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Scout.cs": "namespace League.Scouting { public class Scout { public void Watch() {} } }\n",
      "Decoy.cs": "namespace Garage.Parts { public class Scout { public void Watch() {} } }\n",
      "Main.cs": [
        "namespace App { public class Main {",
        "  private global::League.Scouting.Scout _f = null;",
        "  public void A() { var s = new League.Scouting.Scout(); s.Watch(); }",
        "  public void B(League.Scouting.Scout t) { t.Watch(); }",
        "  public void D() { League.Scouting.Scout u = null; u.Watch(); }",
        "  public void G(global::League.Scouting.Scout g) { g.Watch(); }",
        "  public void F() { _f.Watch(); }",
        "} }",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("a local, a parameter and a field reach the class of the written namespace", () => {
    expect(rows(summary, /\.Watch$/)).toEqual([
      "Main.cs:3 s.Watch -> Scout.cs",
      "Main.cs:4 t.Watch -> Scout.cs",
      "Main.cs:5 u.Watch -> Scout.cs",
      "Main.cs:6 g.Watch -> Scout.cs",
      "Main.cs:7 _f.Watch -> Scout.cs",
    ]);
  });
});

describe("Java receiver typed with its package", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "a/Scout.java": "package com.example.league;\npublic class Scout { public void watch() {} }\n",
      "b/Scout.java": "package com.example.garage;\npublic class Scout { public void watch() {} }\n",
      "c/Main.java": [
        "package com.example.app;",
        "public class Main {",
        "  private com.example.league.Scout f;",
        "  public void a() { var s = new com.example.league.Scout(); s.watch(); }",
        "  public void b(com.example.league.Scout t) { t.watch(); }",
        "  public void d() { com.example.league.Scout u = null; u.watch(); }",
        "  public void e() { f.watch(); }",
        "}",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("Java: a local, a parameter and a field reach the class of the written package", () => {
    expect(rows(summary, /\.watch$/)).toEqual([
      "c/Main.java:4 s.watch -> a/Scout.java",
      "c/Main.java:5 t.watch -> a/Scout.java",
      "c/Main.java:6 u.watch -> a/Scout.java",
      "c/Main.java:7 f.watch -> a/Scout.java",
    ]);
  });

});

describe("Kotlin receiver typed with its package", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "a/Scout.kt": "package com.example.league\nclass Scout { fun watch() {} }\n",
      "b/Scout.kt": "package com.example.garage\nclass Scout { fun watch() {} }\n",
      "c/Main.kt": [
        "package com.example.app",
        "class Main {",
        "  private val f: com.example.league.Scout = com.example.league.Scout()",
        "  fun a() { val s = com.example.league.Scout(); s.watch() }",
        "  fun b(t: com.example.league.Scout) { t.watch() }",
        "  fun d() { val u: com.example.league.Scout = f; u.watch() }",
        "  fun e() { f.watch() }",
        "}",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("Kotlin: a local, a parameter and a field reach the class of the written package", () => {
    expect(rows(summary, /\.watch$/)).toEqual([
      "c/Main.kt:4 s.watch -> a/Scout.kt",
      "c/Main.kt:5 t.watch -> a/Scout.kt",
      "c/Main.kt:6 u.watch -> a/Scout.kt",
      "c/Main.kt:7 f.watch -> a/Scout.kt",
    ]);
  });

  it("Kotlin: a qualified construction reaches that package's class", () => {
    const ctors = (summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile.endsWith("c/Main.kt") && l.strategy === "constructor" && /Scout/.test(l.callName))
      .map((l) => l.targetFile)
      .sort();
    expect(ctors.length).toBeGreaterThan(0);
    expect(ctors.every((f) => f === "a/Scout.kt")).toBe(true);
  });
});

describe("a library namespace does not take a project namesake", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Timer.cs": "namespace League.Clocks { public class Timer { public void Start() {} public Timer() {} } }\n",
      "Outer.cs": "namespace App { public class Outer { public class Inner { public void Tick() {} } } }\n",
      "Main.cs": [
        "using Clocks = League.Clocks;",
        "namespace App { public class Main {",
        "  public void Lib() { System.Threading.Timer t = null; t.Start(); }",
        "  public void Project() { League.Clocks.Timer u = null; u.Start(); }",
        "  public void Nested() { Outer.Inner n = null; n.Tick(); }",
        "  public void Aliased() { Clocks.Timer a = null; a.Start(); }",
        "} }",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("System.Threading.Timer is not the project's Timer", () => {
    expect(rows(summary, /\bt\.Start$/).filter((r) => r.includes("Timer.cs"))).toEqual([]);
  });

  it("League.Clocks.Timer still reaches the project class", () => {
    expect(rows(summary, /\bu\.Start$/)).toEqual(["Main.cs:4 u.Start -> Timer.cs"]);
  });

  it("nested Outer.Inner still reaches the nested class", () => {
    expect(rows(summary, /\bn\.Tick$/)).toEqual(["Main.cs:5 n.Tick -> Outer.cs"]);
  });

  it("a using alias of a project namespace still reaches that class", () => {
    expect(rows(summary, /\ba\.Start$/)).toEqual(["Main.cs:6 a.Start -> Timer.cs"]);
  });
});

describe("a library package constructor does not take a project namesake", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "a/Scout.kt": "package com.example.league\nclass Scout { fun watch() {} }\n",
      "c/Main.kt": [
        "package com.example.app",
        "class Main {",
        "  fun a() { val s = com.example.league.Scout(); s.watch() }",
        "  fun b() { val t = com.example.lib.Scout(); t.watch() }",
        "}",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("com.example.league.Scout() constructs that package's Scout", () => {
    const ctors = (summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile.endsWith("c/Main.kt") && l.strategy === "constructor" && /Scout/.test(l.callName))
      .map((l) => `${l.callName} -> ${l.targetFile}`);
    expect(ctors.some((r) => r.includes("a/Scout.kt"))).toBe(true);
    expect(ctors.some((r) => /com\.example\.lib\.Scout/.test(r))).toBe(false);
  });

  it("com.example.lib.Scout is not the project's Scout", () => {
    const hits = (summary.symbolLinks ?? [])
      .filter((l) => l.sourceFile.endsWith("c/Main.kt") && l.sourceLine >= 4 && l.targetFile.includes("Scout.kt"));
    expect(hits).toEqual([]);
  });
});

describe("a library namespace written before a static call does not take a project namesake", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "File.cs": "namespace League.Garage { public class File { public static bool Exists(string p) { return true; } } }\n",
      "Run.cs": [
        "namespace App { public class Run {",
        "  public bool Lib(string p) { return System.IO.File.Exists(p); }",
        "  public bool Project(string p) { return League.Garage.File.Exists(p); }",
        "} }",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("System.IO.File.Exists is not the project's File.Exists", () => {
    expect(rows(summary, /System\.IO\.File\.Exists$/)).toEqual([]);
  });

  it("League.Garage.File.Exists still reaches the project class", () => {
    expect(rows(summary, /League\.Garage\.File\.Exists$/)).toEqual(["Run.cs:3 League.Garage.File.Exists -> File.cs"]);
  });
});

describe("a value chain through a property named like its type is not a namespace", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "Player.cs": "namespace League.Squad { public class Player { public void Transfer() {} } }\n",
      "Club.cs": "namespace League.Squad { public class Club { public Player Player { get; set; } } }\n",
      "Run.cs": [
        "namespace App { public class Run {",
        "  public void Go(object o) { var x = Lookup.Find(o); x.Player.Transfer(); }",
        "} }",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  it("x.Player.Transfer keeps its link to the project class", () => {
    expect(rows(summary, /x\.Player\.Transfer$/)).toEqual(["Run.cs:2 x.Player.Transfer -> Player.cs"]);
  });
});

describe("a Java value typed through a library package beside an import of its project namesake (real-repo FP)", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "java/Kit.java": "package com.example.league;\npublic class Kit { public void wash() {} public Kit fold() { return this; } public static Kit make() { return null; } }\n",
      "java/Holder.java": "package com.example.league;\npublic class Holder { public static class Net { public void tie() {} } }\n",
      "java/Rack.java": "package com.example.league;\npublic class Rack extends Holder { protected Kit kit; }\n",
      "java/Library.java": [
        "package com.example.app;",
        "import com.example.league.Kit;",
        "public class Library {",
        "  private org.example.gear.Kit kit;",
        "  void field() { kit.wash(); }",
        "  void own(Kit kit) { this.kit.wash(); }",
        "  void chain() { kit.fold().wash(); }",
        "  void param(org.example.gear.Kit kit) { kit.wash(); }",
        "  void local() { org.example.gear.Kit kit = null; kit.wash(); }",
        "  void loop(org.example.gear.Kit[] kits) { for (org.example.gear.Kit kit : kits) { kit.wash(); } }",
        "  void array(org.example.gear.Kit[] kit) { for (int i = 0; ; i++) kit[i].wash(); }",
        "  void resource() { try (org.example.gear.Kit kit = open()) { kit.wash(); } catch (Exception e) {} }",
        "  void other(org.example.gear.Bag kit) { kit.wash(); }",
        "  void lambda() { run(() -> kit.wash()); }",
        "  class Inner { void around() { kit.wash(); } }",
        "}",
        "record Card(org.example.gear.Kit kit) { void shown() { kit.wash(); } }",
        "enum Size { S; org.example.gear.Kit kit; void y() { kit.wash(); } }",
      ].join("\n"),
      "java/Project.java": [
        "package com.example.app;",
        "import com.example.league.Kit;",
        "import com.example.league.Rack; import com.example.league.Holder.Net;",
        "import java.util.List;",
        "public class Project {",
        "  private org.example.gear.Kit kit;",
        "  private Kit bare;",
        "  private com.example.league.Kit whole;",
        "  private Rack.Net net;",
        "  void a() { bare.wash(); }",
        "  void b(org.example.gear.Kit whole) { this.whole.wash(); }",
        "  void c(List<Kit> kits) { kits.forEach(kit -> kit.wash()); }",
        "  void d(List<Kit> kits) { for (Kit kit : kits) { kit.wash(); } }",
        "  void e() { var kit = Kit.make(); kit.wash(); }",
        "  void f(boolean b) {",
        "    if (b) { org.example.gear.Kit kit = null; kit.fold(); }",
        "    else { com.example.league.Kit kit = null; kit.wash(); }",
        "  }",
        "  void g(Kit kit) { kit.wash(); }",
        "  void h(Object o) { if (!(o instanceof Kit kit)) return; kit.wash(); }",
        "  Runnable i() { return new Runnable() { private final Kit kit = Kit.make(); public void run() { kit.wash(); } }; }",
        "  Rack j() { return new Rack() { public void run() { kit.wash(); } }; }",
        "  void k() { class Bag { Kit kit; void run() { this.kit.wash(); } } }",
        "  void l() { net.tie(); }",
        "}",
        "class Later {",
        "  private Kit kit;",
        "  Later(org.example.gear.Kit kit) { this.kit = Kit.make(); this.kit.wash(); }",
        "  void m(boolean b) {",
        "    if (b) { org.example.gear.Kit kit = null; use(kit); }",
        "    kit.wash();",
        "  }",
        "  void n(boolean b, List<Kit> kits) {",
        "    if (b) { org.example.gear.Kit kit = null; use(kit); }",
        "    for (var kit : kits) { kit.wash(); }",
        "  }",
        "  private Kit gear;",
        "  void o(org.example.gear.Bag gear) { this.gear.wash(); }",
        "}",
      ].join("\n"),
    }));
  }, 60_000);
  afterAll(() => done());

  const lines = (file: string): string[] => rows(summary, /\.(?:wash|tie)$/).filter((r) => r.startsWith(file)).map((r) => r.slice(file.length + 1)).sort((a, b) => parseInt(a) - parseInt(b));

  it("links no member of the imported class", () => {
    expect(lines("java/Library.java")).toEqual([]);
  });

  it("keeps the links of the project's type, of a nearer binding and of one that holds after the library's", () => {
    expect(lines("java/Project.java")).toEqual([
      "10 bare.wash -> java/Kit.java",
      "11 this.whole.wash -> java/Kit.java",
      "12 kit.wash -> java/Kit.java",
      "13 kit.wash -> java/Kit.java",
      "14 kit.wash -> java/Kit.java",
      "17 kit.wash -> java/Kit.java",
      "19 kit.wash -> java/Kit.java",
      "20 kit.wash -> java/Kit.java",
      "21 kit.wash -> java/Kit.java",
      "22 kit.wash -> java/Kit.java",
      "23 this.kit.wash -> java/Kit.java",
      "24 net.tie -> java/Holder.java",
      "28 this.kit.wash -> java/Kit.java",
      "31 kit.wash -> java/Kit.java",
      "35 kit.wash -> java/Kit.java",
      "38 this.gear.wash -> java/Kit.java",
    ]);
  });
});
