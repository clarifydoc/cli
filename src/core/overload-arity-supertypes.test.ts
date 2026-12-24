/**
 * A call whose argument count no overload of the receiver's own class accepts continues into the supertypes
 * (superclass chain, then interfaces) before it links nothing. Only a call on a receiver of a known type climbs; a language
 * whose name lookup stops at the declaring class (C++) never does.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language });
}

function callsFrom(analyses: FileAnalysis[], from: string, name: string): string[] {
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === from && l.callName.endsWith(name))
    .map((l) => `${l.sourceLine} ${l.targetSymbol}@${l.targetLine} [${l.strategy}${l.overloadsFit ? ` fit=${l.overloadsFit}` : ""}]`)
    .sort();
}

describe("an arity no own overload accepts continues into the supertypes", () => {
  it("Java: the inherited overload is linked, the own one stays, a namesake decoy and an unknown receiver stay unlinked", async () => {
    const a = await analyzeAll({
      "league/Base.java": [
        "package league;",
        "class Kickoff {}",
        "class Whistle {}",
        "class Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, Whistle w) {}",
        "}",
      ].join("\n"),
      "league/Mid.java": [
        "package league;",
        "class Mid extends Base {",
        "    void handle(Kickoff k, int a, int b, int c) {}",
        "    void handle(Kickoff k, String s, int a, int b, int c) {}",
        "}",
      ].join("\n"),
      "league/Child.java": [
        "package league;",
        "class Child extends Mid {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, int a, int b, int c, int d, int e) {}",
        "    void own(Kickoff k) {",
        "        handle(k);",
        "        this.handle(k, 1, 2);",
        "    }",
        "}",
      ].join("\n"),
      "league/Decoy.java": [
        "package league;",
        "class Decoy {",
        "    void handle(Kickoff k, Whistle w, int a, int b, int c, int d) {}",
        "    void handle(Kickoff k, Whistle w, int a, int b, int c) {}",
        "}",
      ].join("\n"),
      "league/Use.java": [
        "package league;",
        "class Use {",
        "    void run(Child c, Kickoff k, Object unknown) {",
        "        c.handle(k);",
        "        c.handle(k, new Whistle());",
        "        c.handle(k, 1, 2);",
        "        c.handle(k, 1, 2, 3);",
        "        unknown.handle(k);",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(a, "league/Use.java", "handle");
    expect(calls).toContain("4 Base.handle@5 [inheritance]");
    expect(calls).toContain("5 Base.handle@6 [inheritance]");
    expect(calls).toContain("6 Child.handle@3 [injection]");
    expect(calls).toContain("7 Mid.handle@3 [inheritance]");
    // The receiver of unknown type is nobody's: no link, the decoy's handle included.
    expect(calls.some((c) => c.startsWith("8 "))).toBe(false);
    const own = callsFrom(a, "league/Child.java", "handle");
    expect(own).toContain("6 Base.handle@5 [inheritance]");
    expect(own).toContain("7 Child.handle@3 [direct]");
  });

  it("Java: an interface's overload of that arity is the call's when no class declares it", async () => {
    const a = await analyzeAll({
      "league/Referee.java": [
        "package league;",
        "interface Referee {",
        "    void warn(String name);",
        "    void warn(String name, int minute);",
        "}",
      ].join("\n"),
      "league/Official.java": [
        "package league;",
        "abstract class Official implements Referee {",
        "    void warn(String name, int minute, int card) {}",
        "    void warn(String name, int minute, int card, int extra) {}",
        "}",
      ].join("\n"),
      "league/Use.java": [
        "package league;",
        "class Use {",
        "    void run(Official o) {",
        "        o.warn(\"a\");",
        "        o.warn(\"a\", 1, 2);",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(a, "league/Use.java", "warn");
    expect(calls).toContain("4 Referee.warn@3 [inheritance]");
    expect(calls).toContain("5 Official.warn@3 [injection]");
  });

  it("Kotlin and C#: the supertype's overload of the call's arity is linked", async () => {
    const kotlin = await analyzeAll({
      "league/Base.kt": [
        "package league",
        "class Kickoff",
        "open class Base {",
        "    fun handle(k: Kickoff) {}",
        "    fun handle(k: Kickoff, n: Int) {}",
        "}",
      ].join("\n"),
      "league/Child.kt": [
        "package league",
        "class Child : Base() {",
        "    fun handle(k: Kickoff, a: Int, b: Int) {}",
        "    fun handle(k: Kickoff, s: String, a: Int, b: Int) {}",
        "}",
      ].join("\n"),
      "league/Use.kt": [
        "package league",
        "class Use {",
        "    fun run(c: Child, k: Kickoff) {",
        "        c.handle(k)",
        "        c.handle(k, 1)",
        "        c.handle(k, 1, 2)",
        "    }",
        "}",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(kotlin, "league/Use.kt", "handle")).toEqual([
      "4 Base.handle@4 [inheritance]",
      "5 Base.handle@5 [inheritance]",
      "6 Child.handle@3 [injection]",
    ]);
    const csharp = await analyzeAll({
      "League/Base.cs": [
        "namespace League {",
        "  class Kickoff {}",
        "  class Base {",
        "    public void Handle(Kickoff k) {}",
        "    public void Handle(Kickoff k, int n) {}",
        "  }",
        "}",
      ].join("\n"),
      "League/Child.cs": [
        "namespace League {",
        "  class Child : Base {",
        "    public void Handle(Kickoff k, int a, int b) {}",
        "    public void Handle(Kickoff k, string s, int a, int b) {}",
        "  }",
        "}",
      ].join("\n"),
      "League/Use.cs": [
        "namespace League {",
        "  class Use {",
        "    void Run(Child c, Kickoff k) {",
        "      c.Handle(k);",
        "      c.Handle(k, 1);",
        "      c.Handle(k, 1, 2);",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    }, "csharp");
    expect(callsFrom(csharp, "League/Use.cs", "Handle")).toEqual([
      "4 Base.Handle@4 [inheritance]",
      "5 Base.Handle@5 [inheritance]",
      "6 Child.Handle@3 [injection]",
    ]);
  });

  it("C#: a call through an interface leaves out the default only the interface states and still runs the implementation", async () => {
    const a = await analyzeAll({
      "League/IGate.cs": ["namespace League;", "public interface IGate {", "    void Open(bool wide = true);", "    void Shut(bool wide);", "}"].join("\n"),
      "League/Gate.cs": [
        "namespace League;",
        "public class Gate : IGate {",
        "    public void Open(int bay, int hours) { }",
        "    public void Open(bool wide) { }",
        "    public void Shut(int bay, int hours) { }",
        "    public void Shut(bool wide) { }",
        "}",
      ].join("\n"),
      "League/Steward.cs": [
        "namespace League;",
        "public class Steward {",
        "    private readonly IGate _gate;",
        "    public Steward(IGate gate) { _gate = gate; }",
        "    public void Soft() { _gate.Open(); }",
        "    public void Hard() { _gate.Open(true); }",
        "    public void Misfit() { _gate.Shut(); }",
        "}",
      ].join("\n"),
    }, "csharp");
    expect(callsFrom(a, "League/Steward.cs", "Open")).toEqual([
      "5 Gate.Open@4 [interface-redirect]", "5 IGate.Open@3 [injection]", "6 Gate.Open@4 [interface-redirect]", "6 IGate.Open@3 [injection]",
    ]);
    expect(callsFrom(a, "League/Steward.cs", "Shut").filter((c) => c.includes(" Gate."))).toEqual([]);
  });

  it("Groovy: the superclass's overload is linked", async () => {
    const a = await analyzeAll({
      "league/Base.groovy": [
        "package league",
        "class Kickoff {}",
        "class Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, int n) {}",
        "}",
      ].join("\n"),
      "league/Child.groovy": [
        "package league",
        "class Child extends Base {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, String s, int a, int b) {}",
        "}",
      ].join("\n"),
      "league/Use.groovy": [
        "package league",
        "class Use {",
        "    void run(Child c, Kickoff k) {",
        "        c.handle(k)",
        "        c.handle(k, 1, 2)",
        "    }",
        "}",
      ].join("\n"),
    }, "groovy");
    expect(callsFrom(a, "league/Use.groovy", "handle")).toEqual(["4 Base.handle@4 [inheritance]", "5 Child.handle@3 [injection]"]);
  });

  it("C++: a derived class's name hides the base's overloads, so the surplus call links nothing", async () => {
    const a = await analyzeAll({
      "league.cpp": [
        "struct Kickoff {};",
        "struct Base {",
        "    void handle(Kickoff k) {}",
        "    void handle(Kickoff k, int n) {}",
        "};",
        "struct Child : Base {",
        "    void handle(Kickoff k, int a, int b) {}",
        "    void handle(Kickoff k, const char* s, int a, int b) {}",
        "};",
        "void run(Child c, Kickoff k) {",
        "    c.handle(k);",
        "    c.handle(k, 1, 2);",
        "}",
      ].join("\n"),
    }, "cpp");
    const calls = callsFrom(a, "league.cpp", "handle");
    expect(calls.some((c) => c.startsWith("11 "))).toBe(false);
    expect(calls.some((c) => c.startsWith("12 "))).toBe(true);
  });
});

describe("the receiver naming the current object and an approximate count climb too", () => {
  it("Swift: a self., bare or typed call whose count no own overload takes climbs to the supertype's that takes its count and labels", async () => {
    const a = await analyzeAll({
      "League/Referee.swift": [
        "class Kickoff {}",
        "class Referee {",
        "    init() {}",
        "    init(_ k: Kickoff) {}",
        "    func handle(_ k: Kickoff) {}",
        "    func handle(_ k: Kickoff, card: Int) {}",
        "    class func make(_ k: Kickoff) -> Int { return 0 }",
        "}",
      ].join("\n"),
      "League/HeadReferee.swift": [
        "class HeadReferee: Referee {",
        "    init(_ a: Int, _ b: Int) { super.init() }",
        "    func handle(_ k: Kickoff, _ a: Int, _ b: Int) {}",
        "    func handle(_ k: Kickoff, _ a: Int, _ b: Int, _ c: Int) {}",
        "    class func make(_ a: Int, _ b: Int) -> Int { return 0 }",
        "    func whistle(_ k: Kickoff) {",
        "        self.handle(k)",
        "        handle(k, card: 2)",
        "        self.handle(k, 1, 2)",
        "        handle(k, 9)",
        "        _ = Self.make(k)",
        "    }",
        "}",
      ].join("\n"),
      "League/Linesman.swift": [
        "class Linesman {",
        "    func handle(_ k: Kickoff) {}",
        "    func handle(_ k: Kickoff, flag: Bool) {}",
        "}",
      ].join("\n"),
      "League/Use.swift": [
        "class Use {",
        "    func run(c: HeadReferee, k: Kickoff, other: Any) {",
        "        c.handle(k)",
        "        let h = HeadReferee(k)",
        "        c.handle(k, 1, 2)",
        "    }",
        "}",
      ].join("\n"),
    }, "swift");
    const own = callsFrom(a, "League/HeadReferee.swift", "handle");
    expect(own).toContain("7 Referee.handle@5 [inheritance]");
    expect(own).toContain("8 Referee.handle@6 [inheritance]");
    expect(own).toContain("9 HeadReferee.handle@3 [direct]");
    // Two arguments and no label: neither the class nor a supertype has a method taking both.
    expect(own.some((c) => c.startsWith("10 "))).toBe(false);
    expect(callsFrom(a, "League/HeadReferee.swift", "make")).toEqual(["11 Referee.make@7 [inheritance]"]);
    const use = callsFrom(a, "League/Use.swift", "handle");
    expect(use).toEqual(["3 Referee.handle@5 [inheritance]", "5 HeadReferee.handle@3 [injection]"]);
    // A construction never climbs onto the supertype's initializer: the class's own stand in for it.
    expect(callsFrom(a, "League/Use.swift", "HeadReferee")).toEqual([]);
    // The namesake class is nobody's receiver here.
    const all = buildSymbolLinks(a);
    expect(all.some((l) => l.targetFile === "League/Linesman.swift")).toBe(false);
  });

  it("Swift: the class's own definition in an extension elsewhere takes the call before the supertype", async () => {
    const a = await analyzeAll({
      "League/Referee.swift": [
        "class Kickoff {}",
        "class Referee {",
        "    func handle(_ k: Kickoff) {}",
        "    func handle(_ k: Kickoff, card: Int) {}",
        "}",
      ].join("\n"),
      "League/Coach.swift": [
        "class Coach: Referee {",
        "    func handle(_ k: Kickoff, _ a: Int, _ b: Int) {}",
        "    func handle(_ k: Kickoff, _ a: Int, _ b: Int, _ c: Int) {}",
        "    func drill(_ k: Kickoff) {",
        "        self.handle(k)",
        "    }",
        "}",
      ].join("\n"),
      "League/Coach+Bench.swift": [
        "extension Coach {",
        "    func handle(_ k: Kickoff) {}",
        "}",
      ].join("\n"),
    }, "swift");
    const links = buildSymbolLinks(a).filter((l) => l.sourceFile === "League/Coach.swift" && l.callName === "self.handle");
    // The class's own member, not a supertype's: the link keeps its strategy.
    expect(links.map((l) => `${l.targetFile} ${l.targetSymbol}@${l.targetLine} [${l.strategy}]`)).toEqual(["League/Coach+Bench.swift Coach.handle@2 [direct]"]);
  });

  it("Swift: every trailing closure counts, so a call passing two stays on the class's own method that takes them", async () => {
    const a = await analyzeAll({
      "League/Referee.swift": [
        "class Kickoff {}",
        "class Referee {",
        "    func handle(_ a: Int, then: () -> Void) {}",
        "    func service(_ k: Kickoff, done: () -> Void) {}",
        "}",
      ].join("\n"),
      "League/HeadReferee.swift": [
        "class HeadReferee: Referee {",
        "    func handle(_ a: Int, then: () -> Void, other: () -> Void) {}",
        "    func service(_ k: Kickoff, done: () -> Void, failed: () -> Void) {}",
        "    func service(_ k: Kickoff, _ a: Int, _ b: Int, _ c: Int) {}",
        "    func whistle(_ k: Kickoff) {",
        "        handle(3) { } other: { }",
        "        self.service(k) { } failed: { }",
        "        handle(4) { }",
        "    }",
        "}",
      ].join("\n"),
      "League/Linesman.swift": [
        "class Linesman {",
        "    func handle(_ a: Int, then: () -> Void, other: () -> Void) {}",
        "}",
      ].join("\n"),
    }, "swift");
    const calls = callsFrom(a, "League/HeadReferee.swift", "handle");
    expect(calls).toContain("6 HeadReferee.handle@2 [direct]");
    // One trailing closure: two arguments, which only the supertype's method takes.
    expect(calls).toContain("8 Referee.handle@3 [inheritance]");
    expect(callsFrom(a, "League/HeadReferee.swift", "service")).toEqual(["7 HeadReferee.service@3 [direct]"]);
    expect(buildSymbolLinks(a).some((l) => l.targetFile === "League/Linesman.swift")).toBe(false);
  });

  it("a parameter or local spelled like the current object (`me`, `cls`) never climbs into the caller's supertypes", async () => {
    const java = await analyzeAll({
      "league/Club.java": [
        "package league;",
        "class Coach {",
        "    int handle(int a) { return a; }",
        "}",
        "class Club extends Coach {",
        "    int handle(int a, int b, int c) { return a; }",
        "    int handle(String s, boolean f) { return 0; }",
        "    int train(Stadium me) { return me.handle(3); }",
        "    int drill() { Stadium cls = new Stadium(); return cls.handle(5); }",
        "    int own() { return this.handle(6); }",
        "}",
      ].join("\n"),
      "league/Stadium.java": [
        "package league;",
        "class Stadium {",
        "    int handle(int a) { return a; }",
        "    int handle(int a, String gate) { return a; }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(java, "league/Club.java", "handle");
    expect(calls.filter((c) => /^(?:8|9) Coach\./.test(c))).toEqual([]);
    expect(calls).toContain("10 Coach.handle@3 [inheritance]");
    const kotlin = await analyzeAll({
      "league/Club.kt": [
        "package league",
        "open class Coach {",
        "    fun handle(k: Int): Int = k",
        "}",
        "class Club : Coach() {",
        "    fun handle(a: Int, b: Int, c: Int): Int = a",
        "    fun handle(name: String, flag: Boolean): Int = 0",
        "    fun train(me: Stadium): Int = me.handle(3)",
        "    fun drill(): Int { val cls = Stadium(); return cls.handle(6) }",
        "}",
        "class Stadium {",
        "    fun handle(k: Int): Int = k",
        "    fun handle(k: Int, gate: String): Int = k",
        "}",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(kotlin, "league/Club.kt", "handle").filter((c) => c.includes("Coach."))).toEqual([]);
  });

  it("a field or property spelled like another language's current object (`me`, `Self`) never climbs either", async () => {
    const java = await analyzeAll({
      "league/Club.java": [
        "package league;",
        "class Coach {",
        "    int handle(int a) { return a; }",
        "}",
        "class Club extends Coach {",
        "    Stadium me;",
        "    int handle(int a, int b, int c) { return a; }",
        "    int handle(String s, boolean f) { return 0; }",
        "    int train() { return me.handle(3); }",
        "    int own() { return this.handle(6); }",
        "}",
        "class Stadium {",
        "    int handle(int a) { return a; }",
        "    int handle(int a, String gate) { return a; }",
        "}",
      ].join("\n"),
    }, "java");
    const calls = callsFrom(java, "league/Club.java", "handle");
    expect(calls.filter((c) => c.startsWith("9 Coach."))).toEqual([]);
    expect(calls).toContain("10 Coach.handle@3 [inheritance]");
    const csharp = await analyzeAll({
      "League/Club.cs": [
        "namespace League {",
        "  class Coach { public int Handle(int a) => a; }",
        "  class Club : Coach {",
        "    public Stadium Self { get; set; }",
        "    public Stadium Me;",
        "    public int Handle(int a, int b, int c) => a;",
        "    public int Handle(string s, bool f) => 0;",
        "    public int Train() => Self.Handle(3);",
        "    public int Drill() => Me.Handle(3);",
        "    public int Own() => this.Handle(6);",
        "  }",
        "  class Stadium { public int Handle(int a) => a; public int Handle(int a, string gate) => a; }",
        "}",
      ].join("\n"),
    }, "csharp");
    const cs = callsFrom(csharp, "League/Club.cs", "Handle");
    expect(cs.filter((c) => /^(?:8|9) Coach\./.test(c))).toEqual([]);
    expect(cs).toContain("10 Coach.Handle@2 [inheritance]");
  });

  it("a parameter or local `self` of the class's own hierarchy climbs, one of another class does not", async () => {
    const java = await analyzeAll({
      "league/Coach.java": [
        "package league;",
        "interface Drillable { int handle(int a); }",
        "class Coach implements Drillable {",
        "    public int handle(int a) { return a; }",
        "}",
        "class Stadium {",
        "    int handle(int a) { return a; }",
        "}",
        "class YouthClub extends Club {",
        "}",
        "class Rival extends Coach {",
        "}",
      ].join("\n"),
      "away/Club.java": [
        "package away;",
        "public class Club {",
        "    public int handle(int a) { return a; }",
        "}",
      ].join("\n"),
      "league/Club.java": [
        "package league;",
        "import java.util.concurrent.Future;",
        "public class Club extends Coach {",
        "    int handle(int a, int b, int c) { return a; }",
        "    void train() {",
        "        final Club self = this;",
        "        new Thread() { public void run() { self.handle(1); } }.start();",
        "    }",
        "    static int own(Club self) { return self.handle(2); }",
        "    static int above(Coach self) { return self.handle(3); }",
        "    static int contract(Drillable self) { return self.handle(4); }",
        "    static int below(YouthClub self) { return self.handle(5); }",
        "    static <T extends Club> int generic(T self) { return self.handle(6); }",
        "    static int other(Stadium self) { return self.handle(7); }",
        "    int made() { Stadium self = new Stadium(); return self.handle(8); }",
        "    static int namesake(away.Club self) { return self.handle(9); }",
        "    static int library(Future self) { return self.handle(10); }",
        "    int blocks(boolean b) {",
        "        if (b) { Stadium self = new Stadium(); return self.handle(11); }",
        "        else { Club self = this; return self.handle(12); }",
        "    }",
        "    static int sibling(Rival self) { return self.handle(13); }",
        "}",
      ].join("\n"),
    }, "java");
    const climbed = callsFrom(java, "league/Club.java", "self.handle");
    for (const line of [7, 9, 10, 11, 12, 13, 22]) expect(climbed).toContain(`${line} Coach.handle@4 [inheritance]`);
    for (const line of [14, 15, 16, 17]) expect(climbed.filter((c) => c.startsWith(`${line} `))).toEqual([]);
    // One call stands for both blocks' and one of them is the class's own: the function keeps its link.
    expect(climbed.some((c) => /^(?:19|20) Coach\.handle@4 /.test(c))).toBe(true);
    const kotlin = await analyzeAll({
      "league/Club.kt": [
        "package league",
        "typealias Boss = Club",
        "typealias Ground = Stadium",
        "open class Coach {",
        "    fun handle(k: Int): Int = k",
        "}",
        "class Club : Coach() {",
        "    fun handle(a: Int, b: Int, c: Int): Int = a",
        "    fun handle(name: String, flag: Boolean): Int = 0",
        "    fun train(): Int { val self: Club = this; return self.handle(1) }",
        "    fun lead(self: Boss): Int = self.handle(2)",
        "    fun wave(self: Any): Int = self.handle(3)",
        "    fun park(self: Ground): Int = self.handle(4)",
        "    fun open(): Int { val self = Stadium(); return self.handle(5) }",
        "}",
        "class Stadium {",
        "    fun handle(k: Int): Int = k",
        "}",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(kotlin, "league/Club.kt", "self.handle").filter((c) => c.includes("Coach."))).toEqual([
      "10 Coach.handle@5 [inheritance]", "11 Coach.handle@5 [inheritance]", "12 Coach.handle@5 [inheritance]",
    ]);
    const csharp = await analyzeAll({
      "League/Club.cs": [
        "namespace League {",
        "  class Coach { public int Handle(int a) => a; }",
        "  class Club : Coach {",
        "    public int Handle(int a, int b, int c) => a;",
        "    public int Handle(string s, bool f) => 0;",
        "    public int Train() { Club self = this; return self.Handle(1); }",
        "    public int Drill() { dynamic self = this; return self.Handle(2); }",
        "    public static int Park(Stadium self) => self.Handle(3);",
        "  }",
        "  class Stadium { public int Handle(int a) => a; }",
        "}",
      ].join("\n"),
    }, "csharp");
    expect(callsFrom(csharp, "League/Club.cs", "self.Handle").filter((c) => c.includes("Coach."))).toEqual([
      "6 Coach.Handle@2 [inheritance]", "7 Coach.Handle@2 [inheritance]",
    ]);
  });

  it("a `self` typed by a spelling that resolves to no project class still climbs; a library or other project class does not", async () => {
    const scala = await analyzeAll({
      "league/Coach.scala": [
        "package league",
        "abstract class Coach {",
        "  def handle(k: Int): Int = k",
        "}",
        "class Stadium {",
        "  def handle(k: Int): Int = k",
        "}",
        "object Boss { type Alias = Club }",
      ].join("\n"),
      "league/Club.scala": [
        "package league",
        "import league.Boss.Alias",
        "import scala.concurrent.Future",
        "class Club extends Coach {",
        "  type Own = Club",
        "  def handle(a: Int, b: Int, c: Int): Int = a",
        "  def handle(name: String, flag: Boolean): Int = 0",
        "  def train(): Int = { val self: this.type = this; self.handle(1) }",
        "  def drill(): Int = { val self: Club.this.type = this; self.handle(2) }",
        "  def lead(self: this.type): Int = self.handle(3)",
        "  def wave(self: Boss.Alias): Int = self.handle(4)",
        "  def cup(self: Alias): Int = self.handle(5)",
        "  def rest(self: Own): Int = self.handle(6)",
        "  def park(self: Stadium): Int = self.handle(7)",
        "}",
        "object Solo extends Coach {",
        "  def handle(a: Int, b: Int, c: Int): Int = a",
        "  def handle(name: String, flag: Boolean): Int = 0",
        "  def open(): Int = { val self: Solo.type = this; self.handle(8) }",
        "}",
      ].join("\n"),
    }, "scala");
    expect(callsFrom(scala, "league/Club.scala", "self.handle").filter((c) => c.includes("Coach.")).sort()).toEqual(
      [8, 9, 10, 11, 12, 13, 19].map((line) => `${line} Coach.handle@3 [inheritance]`).sort(),
    );
    // The package starts as a well-known library's does: what a class of the project holds is still the project's.
    const kotlin = await analyzeAll({
      "org/apache/league/Club.kt": [
        "package org.apache.league",
        "import org.apache.league.Club.Solo",
        "import java.util.concurrent.Future",
        "open class Coach {",
        "    fun handle(k: Int): Int = k",
        "}",
        "class Club : Coach() {",
        "    fun handle(a: Int, b: Int, c: Int): Int = a",
        "    fun handle(name: String, flag: Boolean): Int = 0",
        "    fun library(self: Future<Int>): Int = self.handle(1)",
        "    companion object : Coach() {",
        "        fun train(): Int { val self: Companion = this; return self.handle(2) }",
        "        fun lead(self: Club.Companion): Int = self.handle(3)",
        "    }",
        "    object Solo : Coach() {",
        "        fun open(): Int { val self: Solo = this; return self.handle(4) }",
        "    }",
        "}",
      ].join("\n"),
    }, "kotlin");
    expect(callsFrom(kotlin, "org/apache/league/Club.kt", "self.handle").filter((c) => c.includes("Coach."))).toEqual([
      "12 Coach.handle@5 [inheritance]", "13 Coach.handle@5 [inheritance]", "16 Coach.handle@5 [inheritance]",
    ]);
    const java = await analyzeAll({
      "league/Club.java": [
        "package league;",
        "import league.Squad.Pack;",
        "class Coach {",
        "    int handle(int a) { return a; }",
        "    static class Kit extends Coach { }",
        "}",
        "class Club extends Coach {",
        "    int handle(int a, int b, int c) { return a; }",
        "    int handle(String s, boolean f) { return 0; }",
        "    static int train(Club.Kit self) { return self.handle(1); }",
        "    static int lead(Pack self) { return self.handle(2); }",
        "}",
        "class Squad { static class Pack extends Club { } }",
        "class Bench { static class Pack { } }",
      ].join("\n"),
    }, "java");
    expect(callsFrom(java, "league/Club.java", "self.handle")).toEqual(["10 Coach.handle@4 [inheritance]", "11 Coach.handle@4 [inheritance]"]);
  });

  it("a supertype carrying the class's own simple name is a supertype, not the class's own part", async () => {
    const a = await analyzeAll({
      "league/Coach.java": [
        "package league;",
        "public class Coach {",
        "    public static class Builder {",
        "        public Builder handle(int a) { return this; }",
        "    }",
        "}",
      ].join("\n"),
      "league/Club.java": [
        "package league;",
        "import league.Coach.Builder;",
        "public class Club extends Coach {",
        "    public static class Builder extends Coach.Builder {",
        "        public Builder handle(int a, int b) { return this; }",
        "        void train() { Builder self = this; self.handle(1); }",
        "        void lead() { Coach.Builder self = this; self.handle(2); }",
        "    }",
        "}",
      ].join("\n"),
    }, "java");
    expect(callsFrom(a, "league/Club.java", "self.handle")).toEqual(["6 Builder.handle@4 [inheritance]", "7 Builder.handle@4 [inheritance]"]);
  });

  it("Kotlin: a bare call in an inner class whose own overloads misfit links no namesake", async () => {
    const a = await analyzeAll({
      "league/Club.kt": [
        "package league",
        "open class Coach {",
        "    fun handle(k: Int): Int = k",
        "    fun handle(k: Int, note: String): Int = k",
        "}",
        "class Club : Coach() {",
        "    fun handle(a: Int, b: Int, c: Int): Int = a",
        "    fun handle(name: String, flag: Boolean): Int = 0",
        "    fun train(): Int = this.handle(3)",
        "    inner class Squad {",
        "        fun handle(a: String, b: String): Int = 0",
        "        fun handle(a: String, b: String, c: String): Int = 0",
        "        fun drill(): Int = handle(7)",
        "    }",
        "}",
      ].join("\n"),
      "league/Stadium.kt": [
        "package league",
        "class Stadium {",
        "    fun handle(k: Int): Int = k",
        "    fun handle(k: Int, gate: String): Int = k",
        "}",
      ].join("\n"),
    }, "kotlin");
    const calls = callsFrom(a, "league/Club.kt", "handle");
    expect(calls).toContain("9 Coach.handle@3 [inheritance]");
    // The inner class's own overloads take no one argument, and the inner class has no supertype: the call links none of them.
    expect(calls.filter((c) => c.startsWith("13 ") && !c.startsWith("13 Coach.handle@3"))).toEqual([]);
    expect(buildSymbolLinks(a).some((l) => l.targetFile === "league/Stadium.kt")).toBe(false);
  });
});
