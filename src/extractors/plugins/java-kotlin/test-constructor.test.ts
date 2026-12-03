import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaKotlinExtractor } from "./functions-classes.js";
import { scopeTestMarks } from "../shared/test-attributes.js";
import { kotestSupportHooks } from "./kotest.js";
import { markKotlinTestConstructors } from "./test-constructor.js";

async function classesOf(src: string) {
  const tree = await parseSource(src, "kotlin" as any, "X.kt");
  return new JavaKotlinExtractor().extractClasses(tree, src);
}

describe("a Kotlin test class's primary constructor", () => {
  it("calls what its default values call and is a hook of its class; a fixture class's stays unmarked", async () => {
    const [club, fixtures, plain] = await classesOf(`class ClubTest(private val stadium: Stadium = Stadiums.open(), val name: String = "x") {
  @Test fun seats() { }
}
class ClubFixtures(private val garage: Garage = Garages.open()) { fun park() { } }
class ClubTestInjected(private val vets: VetRepository) {
  @Test fun lists() { }
}`);
    const all = [club!, fixtures!, plain!];
    scopeTestMarks([], all, true);
    kotestSupportHooks(all);
    markKotlinTestConstructors(all);
    const ctor = (c: typeof club) => c!.methods.find((m) => m.name === "constructor")!;
    expect(ctor(club).calls.map((c) => c.name)).toEqual(["Stadiums.open"]);
    expect(ctor(club).testCase).toEqual({ title: "constructor", path: ["ClubTest"], kind: "hook" });
    // A decoy: the same default-value call in a class with no cases is a call of its constructor, never a hook.
    expect(ctor(fixtures).calls.map((c) => c.name)).toEqual(["Garages.open"]);
    expect(ctor(fixtures).testCase).toBeUndefined();
    // …and a JUnit class's constructor hook makes no Kotest spec of it: the fixture's other methods stay unmarked.
    expect(fixtures!.methods.every((m) => !m.testCase)).toBe(true);
    // Injected parameters call nothing, so there is nothing for a hook to stand for.
    expect(ctor(plain).testCase).toBeUndefined();
  });
});
