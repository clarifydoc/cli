import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { PhpExtractor } from "./functions-classes.js";

describe("PHPUnit methods marked as test cases", () => {
  it("marks test* methods of a TestCase subclass, @test and #[Test] methods and the hooks; a helper class stays unmarked", async () => {
    const SRC = `<?php
class ClubTest extends TestCase {
  protected function setUp(): void { }
  public function testRanks() { $this->helper(); }
  /** @test */
  public function ranks_leader() { }
  /** @testdox Scores */
  public function scores() { }
  #[Test]
  public function attr() { }
  private function testPrivate() { }
  public function helper() { }
}
class Plain { public function testHelper() { } }`;
    const tree = await parseSource(SRC, "php" as any, "C.php");
    const [club, plain] = await new PhpExtractor().extractClasses(tree, SRC);
    const marks = (c: typeof club) => Object.fromEntries(c!.methods.map((m) => [m.name, m.testCase?.kind ?? null]));
    expect(marks(club)).toEqual({ setUp: "hook", testRanks: "case", ranks_leader: "case", scores: null, attr: "case", testPrivate: null, helper: null });
    expect(marks(plain)).toEqual({ testHelper: null });
  });
});
