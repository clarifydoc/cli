import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaKotlinExtractor } from "./functions-classes.js";
import type { ClassInfo } from "../../../types/analysis.js";
import { scopeTestMarks } from "../shared/test-attributes.js";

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
