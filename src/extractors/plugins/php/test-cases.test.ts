import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { PhpExtractor } from "./functions-classes.js";
import { scopePhpTestMarks } from "./test-cases.js";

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

describe("Pest registrations as test cases", () => {
  const PEST = `<?php
use App\\Models\\Club;
uses(RefreshDatabase::class);
beforeEach(function () { $this->club = Club::factory()->create(); });
it('ranks the leader', function () { $club = new Club(); $club->rank(); })->group('league');
test('scores', fn () => expect(Club::score())->toBe(3));
describe('matches', function () {
  it('is played', function () { Match::play(); });
  afterEach(function () { Match::reset(); });
});
it('is pending')->todo();
describe(Club::class, function () { it('wins', function () { Club::win(); }); });
`;
  it("reads each closure as a function of its title path, owning its calls", async () => {
    const tree = await parseSource(PEST, "php" as any, "tests/ClubTest.php");
    const fns = await new PhpExtractor().extractFunctions(tree, PEST);
    expect(fns.map((f) => [f.name, f.testCase?.kind, f.testCase?.path])).toEqual([
      ["beforeEach", "hook", []],
      ["it ranks the leader", "case", []],
      ["scores", "case", []],
      ["matches", "suite", []],
      ["matches › it is played", "case", ["matches"]],
      ["matches › afterEach", "hook", ["matches"]],
      ["it is pending", "case", []],
      ["Club", "suite", []],
      ["Club › it wins", "case", ["Club"]],
    ]);
    const calls = (n: string) => fns.find((f) => f.name === n)!.calls.map((c) => c.name);
    expect(calls("it ranks the leader")).toContain("club.rank");
    expect(calls("matches")).toEqual([]);
    expect(calls("matches › it is played")).toContain("play");
  });

  it("removes only the Pest functions from a production file, never another function with a testCase", async () => {
    const src = PEST + "function helper() { }\n";
    const functions = await new PhpExtractor().extractFunctions(await parseSource(src, "php" as any, "src/x.php"), src);
    const real = functions.find((f) => f.name === "helper")!;
    real.testCase = { title: "helper", path: [], kind: "case" };
    scopePhpTestMarks(functions, [], false);
    expect(functions).toEqual([real]);
  });

  it("drops the registrations of a production file; a plain file calling it() declares nothing else", async () => {
    const functions = (await new PhpExtractor().extractFunctions(await parseSource(PEST, "php" as any, "src/x.php"), PEST));
    scopePhpTestMarks(functions, [], false);
    expect(functions).toEqual([]);
  });
});
