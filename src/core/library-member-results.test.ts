import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles } from "./scan-testkit.js";

/**
 * A value read through library calls whose results the plugin states (`new ProcessBuilder(cmd).start()` is a `Process`) is no
 * project class, so its members never link the one project method of the name (real-repo FP). A library value whose member may
 * give any class back keeps the guess, and so does a name another declaration may bind at the call.
 */
describe("a local a library's member gave back", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scanFiles({
      "lib/Referee.java": "package com.example.lib;\npublic class Referee {\n  public int waitFor() { return 0; }\n  public void whistle() {}\n}\n",
      "lib/Club.java": "package com.example.lib;\npublic class Club { public void promote() {} }\n",
      "java/Run.java": [
        "package com.example.app;",
        "import java.util.*;",
        "public class Run {",
        "  void made() { var job = new ProcessBuilder(cmd()).start(); job.waitFor(); }",
        "  void chained() { var job = new ProcessBuilder().directory(dir()).command(\"a\").inheritIO().start(); job.waitFor(); }",
        "  void handed(ProcessBuilder shift) { var job = shift.start(); job.waitFor(); }",
        "  void named(java.io.File crest) { var name = crest.getName(); name.whistle(); }",
        "  void read() { var club = new ObjectMapper().readValue(text, Club.class); club.promote(); }",
        "  void held() { var club = new AtomicReference<>(best).get(); club.promote(); }",
        "  void local() { var club = new ThreadLocal<Club>().get(); club.promote(); }",
        "  void listed() { var club = new ArrayList<>(garages).get(0); club.promote(); }",
        "  void mapped() { var club = new HashMap<>(byName).get(\"home\"); club.promote(); }",
        "  void either(boolean b) {",
        "    if (b) { var job = new ProcessBuilder(cmd()).start(); }",
        "    else { var job = pick(); job.waitFor(); }",
        "  }",
        "  void seen(Referee referee) {}",
        "}",
      ].join("\n"),
      "groovy/Spec.groovy": [
        "package com.example.spec",
        "class Spec {",
        "  def made() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    def shift = [job: 1]",
        "    job.waitFor()",
        "  }",
        "  def chained() {",
        "    def job = new ProcessBuilder()",
        "      .directory(file(\"garage\"))",
        "      .command(cmd())",
        "      .start()",
        "    job?.waitFor()",
        "  }",
        "  def folder() {",
        "    def folder = new ProcessBuilder(cmd()).directory()",
        "    folder.whistle()",
        "  }",
        "  def assigned() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    job = pick()",
        "    job.waitFor()",
        "  }",
        "  def closure() {",
        "    if (ready) { ",
        "      def job = new ProcessBuilder(cmd()).start()",
        "    }",
        "    shifts.each { club, job -> job.waitFor() }",
        "  }",
        "  def read() {",
        "    def club = new ObjectMapper().readValue(text, Club.class)",
        "    club.promote()",
        "    def first = new ArrayList(garages).get(0)",
        "    first.promote()",
        "    def home = new HashMap(byName).get(\"home\")",
        "    home.promote()",
        "  }",
        "}",
      ].join("\n"),
    }, { rootName: "app", stableOutput: true }));
  }, 60_000);
  afterAll(() => done());

  const lines = (file: string): string[] =>
    (summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && /\.(?:waitFor|whistle|promote)$/.test(l.callName)).map((l) => `${l.sourceLine} ${l.callName}`).sort((a, b) => parseInt(a) - parseInt(b));

  it("Java: links only what a library member may have given back from the project", () => {
    expect(lines("java/Run.java")).toEqual(["8 club.promote", "9 club.promote", "10 club.promote", "11 club.promote", "12 club.promote", "15 job.waitFor"]);
  });

  it("Groovy: the same, an overload without arguments and a name bound again included", () => {
    expect(lines("groovy/Spec.groovy")).toEqual(["17 folder.whistle", "22 job.waitFor", "28 job.waitFor", "32 club.promote", "34 first.promote", "36 home.promote"]);
  });
});

describe("a name that held a library's result elsewhere", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  const JOB = 'job = new ProcessBuilder("a").start();';
  beforeAll(async () => {
    ({ summary, done } = await scanFiles({
      "lib/Referee.java": "package com.example.lib;\npublic class Referee { public int waitFor() { return 0; } }\n",
      "lib/TextTools.groovy": "package com.example.lib\nclass TextTools {\n  static String polish(String self) { self }\n}\n",
      "java/Run.java": [
        "package com.example.app;",
        "import com.example.lib.Referee;",
        "public class Run {",
        "  Object job; Bench bench; void seen(Referee referee) {}",
        `  void lambda() { { var ${JOB} } bench.each(job -> job.waitFor()); }`,
        `  void loop() { { var ${JOB} } for (var job : bench.all()) { job.waitFor(); } }`,
        `  void resource() { { var ${JOB} } try (var job = bench.open()) { job.waitFor(); } }`,
        `  void pattern(Object o) { { var ${JOB} } switch (o) { case Tray(var job) -> job.waitFor(); default -> {} } }`,
        "",
        `  void after() { { var ${JOB} } job.waitFor(); }`,
        `  void inner() { var ${JOB} new Shift() { void go(Object job) { job.waitFor(); } }; }`,
        `  void taken() { var ${JOB} var next = bench.of(job.exitValue()); next.waitFor(); }`,
        `  void library() { var ${JOB} var same = (job); bench.run(() -> same.destroyForcibly().waitFor()); }`,
        `  void typed(java.io.File crest) { try (var job = new ProcessBuilder("a").start()) { job.waitFor(); } }`,
        "}",
      ].join("\n"),
      "groovy/Runner.groovy": [
        "package com.example.app",
        "class Runner {",
        "  def job",
        "  def own() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    this.job.waitFor()",
        "  }",
        "  def after() {",
        "    if (ready) {",
        "      def job = new ProcessBuilder(cmd()).start()",
        "    }",
        "    job.waitFor()",
        "  }",
        "  def typed() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    shifts.each { Object job ->",
        "      job.waitFor()",
        "    }",
        "  }",
        "  def listed() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    shifts.each {",
        "      a, job ->",
        "      job.waitFor()",
        "    }",
        "  }",
        "  def tuple() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    (club, job) = bench.pair()",
        "    job.waitFor()",
        "  }",
        "  def caught() {",
        "    try {",
        "      def job = new ProcessBuilder(cmd()).start()",
        "    } catch (job) {",
        "      job.waitFor()",
        "    }",
        "  }",
        "  def anonymous() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    new Shift() {",
        "      def go() { job.waitFor() }",
        "    }",
        "  }",
        "  def category() {",
        "    def name = new File(path()).getName()",
        "    use(TextTools) { name.polish() }",
        "  }",
        "  def library() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    new Pitch().within(10) { ready(new File(path())) }",
        "    if (ready) {",
        "      shifts.each { club -> job.waitFor() }",
        "    }",
        "    assert job.exitValue() == 0",
        "  }",
        "  def counted() {",
        "    def job = new ProcessBuilder(cmd()).start()",
        "    ready(job-->0)",
        "    job.waitFor()",
        "  }",
        "}",
      ].join("\n"),
    }, { rootName: "app", stableOutput: true }));
  }, 60_000);
  afterAll(() => done());

  const lines = (file: string): string[] =>
    (summary.symbolLinks ?? []).filter((l) => l.sourceFile === file && /\.(?:waitFor|polish)$/.test(l.callName)).map((l) => `${l.sourceLine} ${l.callName}`)
      .filter((row, i, all) => all.indexOf(row) === i).sort((a, b) => parseInt(a) - parseInt(b));

  it("Java: keeps the links another declaration's value may have", () => {
    expect(lines("java/Run.java")).toEqual(["5 job.waitFor", "6 job.waitFor", "7 job.waitFor", "8 job.waitFor", "10 job.waitFor", "11 job.waitFor", "12 next.waitFor"]);
  });

  it("Groovy: the same, a category's method on the library's value included", () => {
    expect(lines("groovy/Runner.groovy")).toEqual(["6 job.waitFor", "12 job.waitFor", "17 job.waitFor", "24 job.waitFor", "30 job.waitFor", "36 job.waitFor", "42 job.waitFor", "47 name.polish"]);
  });
});

describe("a project class named like the library's", () => {
  it("keeps its own results", async () => {
    const { summary, done } = await scanFiles({
      "lib/ProcessBuilder.java": "package com.example.lib;\npublic class ProcessBuilder {\n  public Shift start() { return null; }\n  public Object pick() { return null; }\n}\n",
      "lib/Shift.java": "package com.example.lib;\npublic class Shift { public void waitFor() {} }\n",
      "java/Run.java": "package com.example.app;\nimport com.example.lib.ProcessBuilder;\npublic class Run { void a() { var job = new ProcessBuilder().start(); job.waitFor(); } }\n",
      "java/Handed.java": "package com.example.app;\nimport com.example.lib.ProcessBuilder;\npublic class Handed { void a(ProcessBuilder builder) { var job = builder.start(); job.waitFor(); } }\n",
    }, { rootName: "app", stableOutput: true });
    try {
      const hits = (summary.symbolLinks ?? []).filter((l) => l.callName === "job.waitFor").map((l) => `${l.sourceFile} -> ${l.targetSymbol}`).sort();
      expect(hits).toEqual(["java/Handed.java -> Shift.waitFor", "java/Run.java -> Shift.waitFor"]);
    } finally {
      await done();
    }
  });
});
