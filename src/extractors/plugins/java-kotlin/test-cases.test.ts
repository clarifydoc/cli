import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaKotlinExtractor } from "./functions-classes.js";
import type { ClassInfo } from "../../../types/analysis.js";
import { scopeTestMarks } from "../shared/test-attributes.js";
import { kotestSupportHooks } from "./kotest.js";

async function classesOf(src: string, lang: "java" | "kotlin"): Promise<ClassInfo[]> {
  const tree = await parseSource(src, lang as any, lang === "java" ? "X.java" : "X.kt");
  return new JavaKotlinExtractor().extractClasses(tree, src);
}
const marks = (cls: ClassInfo | undefined) => Object.fromEntries((cls?.methods ?? []).map((m) => [m.name, m.testCase?.kind ?? null]));

describe("JUnit methods marked as test cases", () => {
  it("marks @Test, @ParameterizedTest and hooks in Java; a helper and an @Test class stay unmarked", async () => {
    const [club, decoy] = await classesOf(`class ClubTest {
  @BeforeEach void setUp() { }
  @Test void ranksClub() { helper(); }
  @ParameterizedTest @ValueSource(ints = {1}) void many(int n) { }
  @org.junit.Test(expected = Exception.class) public void old() { }
  void helper() { }
}
@Test class Decoy { void run() { } }`, "java");
    expect(marks(club)).toEqual({ setUp: "hook", ranksClub: "case", many: "case", old: "case", helper: null });
    expect(club!.methods[1]!.testCase).toEqual({ title: "ranksClub", path: ["ClubTest"], kind: "case" });
    expect(marks(decoy)).toEqual({ run: null });
  });

  it("marks Kotlin backtick-named tests under their unquoted title", async () => {
    const [cls] = await classesOf("class PlayerTest {\n  @Test fun scores() { helper() }\n  @Test\n  fun `scores twice`() { }\n  fun helper() { }\n}", "kotlin");
    expect(marks(cls)).toEqual({ scores: "case", "`scores twice`": "case", helper: null });
    expect(cls!.methods[1]!.testCase!.title).toBe("scores twice");
  });
});

describe("test marks are scoped by core's test-file verdict", () => {
  it("drops a production Aspect's @Before/@After marks and keeps a @Nested class under its owner", async () => {
    const classes = await classesOf(`class Outer {
  @BeforeEach void setUp() { }
  @Nested class Late {
    @Test void settles() { }
  }
}
@Aspect class MatchAdvice {
  @Before("execution(* *(..))") void before() { }
}`, "java");
    const kept = classes.map((c) => ({ ...c, methods: c.methods.map((m) => ({ ...m, testCase: m.testCase && { ...m.testCase } })) }));
    scopeTestMarks([], kept, true);
    expect(kept.find((c) => c.name === "Late")!.methods[0]!.testCase!.path).toEqual(["Outer", "Late"]);
    expect(kept.find((c) => c.name === "Outer")!.methods[0]!.testCase!.path).toEqual(["Outer"]);
    scopeTestMarks([], classes, false);
    expect(classes.flatMap((c) => c.methods).filter((m) => m.testCase)).toEqual([]);
  });
});

describe("Kotest string specs: each registration is a method of the spec", () => {
  const SPEC = `import io.kotest.core.spec.style.FunSpec
class ClubSpec : FunSpec({
  val squad = Squad()
  beforeTest { coach.reset() }
  test("signs a player") { squad.sign("Ann") }
  context("outer") {
    val kit = Kit()
    test("releases") { squad.release(kit.pick()) }
  }
})
class NameSpec : StringSpec({
  "adds names" { Squad().sign("n") }
})
class DescSpec : DescribeSpec({
  describe("club") { it("signs") { Squad().sign("d") } }
})
class BehSpec : BehaviorSpec({
  given("a club") { \`when\`("signing") { then("it counts") { Squad().sign("b") } } }
})
class Classic : FunSpec() {
  init { test("in init") { Squad().sign("i") } }
}
class Plain { fun run() { test("not a spec") { Squad().sign("x") } } }
class Helper { fun test(name: String, block: () -> Unit) { block() } }
`;
  it("names each test by its title path with its own calls, hooks and suites marked", async () => {
    const classes = await classesOf(SPEC, "kotlin");
    const by = (n: string) => classes.find((c) => c.name === n)!;
    const rows = (n: string) => by(n).methods.filter((m) => m.testCase).map((m) => [m.name, m.testCase!.kind, m.testCase!.path.join("/"), m.calls.map((c) => c.name).join(",")]);
    expect(rows("ClubSpec")).toEqual([
      ["constructor", "hook", "ClubSpec", "new FunSpec,Squad"],
      ["beforeTest", "hook", "ClubSpec", "coach.reset"],
      ["signs a player", "case", "ClubSpec", "squad.sign"],
      ["outer", "hook", "ClubSpec/outer", "Kit"],
      ["outer › releases", "case", "ClubSpec/outer", "squad.release,kit.pick"],
    ]);
    // What the body does outside a registration is the constructor's; a suite's local types its tests' receivers.
    expect(by("ClubSpec").methods.find((m) => m.name === "constructor")!.calls.map((c) => c.name)).toEqual(["new FunSpec", "Squad"]);
    expect(by("ClubSpec").methods.find((m) => m.name === "outer › releases")!.localTypes!.map((l) => `${l.name}:${l.type}`)).toEqual(["kit:Kit", "squad:Squad"]);
    expect(rows("NameSpec").filter((r) => r[0] !== "constructor")).toEqual([["adds names", "case", "NameSpec", "Squad().sign,Squad"]]);
    expect(rows("DescSpec").map((r) => r[0])).toEqual(["constructor", "club", "club › signs"]);
    expect(rows("BehSpec").map((r) => [r[0], r[1]]).filter((r) => r[0] !== "constructor")).toEqual([["a club", "suite"], ["a club › signing", "suite"], ["a club › signing › it counts", "case"]]);
    expect(rows("Classic").map((r) => r[0])).toEqual(["constructor", "in init"]);
  });

  it("leaves a test(…) { } call outside a spec alone", async () => {
    const classes = await classesOf(SPEC, "kotlin");
    for (const n of ["Plain", "Helper"]) expect(classes.find((c) => c.name === n)!.methods.some((m) => m.testCase)).toBe(false);
    expect(classes.find((c) => c.name === "Plain")!.methods[0]!.calls.map((c) => c.name)).toContain("test");
  });

  it("suffixes a title the spec repeats with its line", async () => {
    const [cls] = await classesOf(`import io.kotest.core.spec.style.FunSpec
class DupSpec : FunSpec({
  test("signs") { a() }
  test("signs") { b() }
})`, "kotlin");
    expect(cls!.methods.filter((m) => m.testCase && m.name !== "constructor").map((m) => m.name)).toEqual(["signs", "signs at line 4"]);
  });

  it("keeps a spec of thousands of tests, each with a val, linear and each test with only the vals it names", async () => {
    const n = 3000;
    const body = Array.from({ length: n }, (_, i) => `  val club${i} = Club()\n  test("signs ${i}") { club${i}.sign() }`).join("\n");
    const started = Date.now();
    const [cls] = await classesOf(`import io.kotest.core.spec.style.FunSpec\nclass BigSpec : FunSpec({\n${body}\n})`, "kotlin");
    expect(Date.now() - started).toBeLessThan(8000);
    const cases = cls!.methods.filter((m) => m.testCase?.kind === "case");
    expect(cases).toHaveLength(n);
    expect(cases[5]!.localTypes!.map((l) => l.name)).toEqual(["club5"]);
  });
});

describe("JUnit 3 test* methods", () => {
  it("marks public void test* methods and setUp/tearDown of a TestCase subclass, directly or through a project base", async () => {
    const [direct, viaBase, runner, plain] = await classesOf(`import junit.framework.TestCase;
class ClubTest extends TestCase {
  protected void setUp() { }
  public void testRanks() { helper(); }
  public void testWithArg(int n) { }
  private void testHidden() { }
  public void helper() { }
}
class MatchTest extends AbstractLeagueTestCase {
  public void testScores() { }
  protected void tearDown() { }
}
class GarageTest extends LeagueTest {
  @Test public void works() { }
  public void testNot() { }
}
class Car extends Vehicle { public void testDrive() { } }`, "java");
    expect(marks(direct)).toEqual({ setUp: "hook", testRanks: "case", testWithArg: null, testHidden: null, helper: null });
    expect(marks(viaBase)).toEqual({ testScores: "case", tearDown: "hook" });
    expect(marks(runner)).toEqual({ works: "case", testNot: null });
    // A base of another name may be a test base in another file: the mark is a guess core confirms or drops.
    expect(marks(plain)).toEqual({ testDrive: "case" });
    expect(plain!.methods[0]!.testCase!.inherited).toBe(true);
    expect(direct!.methods.every((m) => !m.testCase?.inherited) && viaBase!.methods.every((m) => !m.testCase?.inherited)).toBe(true);
  });
});

describe("JUnit 3 skips static and abstract test* methods", () => {
  it("marks only public instance methods", async () => {
    const [cls] = await classesOf(`abstract class ClubTest extends TestCase {
  public static void testShared() { }
  public abstract void testLater();
  public void testRuns() { }
}`, "java");
    expect(marks(cls)).toEqual({ testShared: null, testLater: null, testRuns: "case" });
  });
});

describe("Kotest spec body outside a registration", () => {
  it("is a hook of the whole spec, so a case reaches what the body builds; a describe<Type> { } suite is read through", async () => {
    const [cls] = await classesOf(`import io.kotest.core.spec.style.DescribeSpec
class GarageSpec : DescribeSpec({
  describe<Garage> {
    val garage by lazy { Garage() }
    it("parks") { garage.park() }
  }
})`, "kotlin");
    const rows = cls!.methods.filter((m) => m.testCase).map((m) => [m.name, m.testCase!.kind, m.calls.map((c) => c.name).join(",")]);
    expect(rows).toEqual([["constructor", "hook", "new DescribeSpec,describe,lazy,Garage"], ["parks", "case", "garage.park"]]);
  });
});

describe("Kotest spec with no case read", () => {
  it("marks no hook: a hooks-only file would credit nothing", async () => {
    const [cls] = await classesOf(`import io.kotest.core.spec.style.DescribeSpec
class KickoffSpec : DescribeSpec({
  beforeTest { referee.reset() }
  describe<Kickoff> {
    val kickoff by lazy { Kickoff() }
    // it("starts") { kickoff.start() }
  }
})`, "kotlin");
    expect(cls!.methods.some((m) => m.testCase?.kind === "hook" || m.testCase?.kind === "case")).toBe(false);
  });
});

describe("Kotest specs: what stands for the spec", () => {
  it("makes a suite that calls something in its own body a hook scoped to it, and the classes beside the spec hooks of it", async () => {
    const classes = await classesOf(`import io.kotest.core.spec.style.DescribeSpec
class GarageSpec : DescribeSpec({
  describe("garage") {
    val garage = Garage()
    it("parks") { garage.park() }
  }
})
class FakeValet { fun fetch() { Car() } }`, "kotlin");
    const spec = classes.find((c) => c.name === "GarageSpec")!;
    expect(spec.methods.filter((m) => m.testCase).map((m) => [m.name, m.testCase!.kind, m.testCase!.path.join("/")])).toEqual([
      ["constructor", "hook", "GarageSpec"], ["garage", "hook", "GarageSpec/garage"], ["garage › parks", "case", "GarageSpec/garage"],
    ]);
    kotestSupportHooks(classes);
    expect(classes.find((c) => c.name === "FakeValet")!.methods.map((m) => [m.name, m.testCase?.kind, m.testCase?.path.join("/")])).toEqual([["fetch", "hook", "GarageSpec"]]);
  });
});
