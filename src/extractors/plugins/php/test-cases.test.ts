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

describe("PHPUnit constructor as a hook", () => {
  it("marks a test class's __construct a hook of its class; a fixture class's stays unmarked", async () => {
    const SRC = `<?php
final class ClubTest extends TestCase {
  public function __construct(string $name) { parent::__construct($name); $this->stadium = Stadium::open(); }
  public function testSeats() { }
}
final class ClubFixtures { public function __construct() { Garage::open(); } }`;
    const tree = await parseSource(SRC, "php" as any, "C.php");
    const [club, fixtures] = await new PhpExtractor().extractClasses(tree, SRC);
    const marks = (c: typeof club) => Object.fromEntries(c!.methods.map((m) => [m.name, m.testCase ? `${m.testCase.kind}:${m.testCase.path.join(".")}` : null]));
    expect(marks(club)).toEqual({ __construct: "hook:ClubTest", testSeats: "case:ClubTest" });
    expect(marks(fixtures)).toEqual({ __construct: null });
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
      ["uses RefreshDatabase", "hook", []],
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

  it("runs a top-level hook before every case of its file, and a describe's hook before its suite's cases", async () => {
    const tree = await parseSource(PEST, "php" as any, "tests/ClubTest.php");
    const fns = await new PhpExtractor().extractFunctions(tree, PEST);
    const scope = (n: string) => fns.find((f) => f.name === n)!.testCase!.scope;
    expect(scope("beforeEach")).toBe("file");
    expect(scope("matches › afterEach")).toBeUndefined();
  });

  it("reads a case's datasets as calls it makes, and dataset() as a hook of no suite", async () => {
    const SRC = `<?php
dataset('clubs', function () { return [Club::make('red'), Club::make('blue')]; });
dataset('plain', ['a', 'b']);
it('renames', function (Club $club) { $club->rename('x'); })->with('clubs');
it('plays', function ($home) { Fixture::play($home); })->with(fn () => [Stadium::open()])->group('league');
it('counts', function ($n) { })->with([Garage::count(), 2]);
it('is decoyed by a string', function () { })->with(['one', 'two']);`;
    const fns = await new PhpExtractor().extractFunctions(await parseSource(SRC, "php" as any, "tests/ClubTest.php"), SRC);
    const row = (n: string) => fns.find((f) => f.name === n)!;
    expect(row("dataset clubs").testCase).toEqual({ title: "dataset clubs", path: [], kind: "hook" });
    expect(row("dataset clubs").calls.map((c) => c.name)).toEqual(["Club.make"]);
    expect(row("dataset plain").calls).toEqual([]);
    expect(row("it renames").calls.map((c) => c.name)).toContain("dataset clubs");
    expect(row("it plays").calls.map((c) => c.name)).toEqual(expect.arrayContaining(["Stadium.open", "Fixture.play"]));
    expect(row("it counts").calls.map((c) => c.name)).toContain("Garage.count");
    expect(row("it is decoyed by a string").calls).toEqual([]);
  });

  it("reads uses()/pest()->extend() bindings as hooks: the base's setUp/tearDown and the chained hook closures, bound to the folders ->in() names", async () => {
    const SRC = `<?php
use Tests\\LeagueCase;
uses(LeagueCase::class)->in('Feature');
pest()->extend(Tests\\TestCase::class)->use(RefreshDatabase::class)->beforeEach(function () { seedLeague(); })->in('Feature', 'Integration');
pest()->beforeEach(function () { openStadium(); });
uses(Plain::class);
function seedLeague() { }
$decoy->uses(Other::class)->in('Feature');`;
    const fns = await new PhpExtractor().extractFunctions(await parseSource(SRC, "php" as any, "tests/Pest.php"), SRC);
    const hooks = fns.filter((f) => f.testCase);
    expect(hooks.map((f) => [f.name, f.testCase!.scope, f.testCase!.under])).toEqual([
      ["uses LeagueCase in Feature", "folder", ["Feature"]],
      ["uses TestCase in Feature, Integration", "folder", ["Feature", "Integration"]],
      ["uses hooks", "file", undefined],
      ["uses Plain", "file", undefined],
    ]);
    expect(hooks[0]!.calls.map((c) => c.name)).toEqual(["LeagueCase.setUp", "LeagueCase.tearDown"]);
    expect(hooks[1]!.calls.map((c) => c.name)).toEqual(["seedLeague", "TestCase.setUp", "TestCase.tearDown"]);
    expect(hooks[2]!.calls.map((c) => c.name)).toEqual(["openStadium"]);
  });

  it("reads __DIR__ . '/Unit' as the folder Unit, and leaves out a binding whose ->in() it cannot read", async () => {
    const SRC = `<?php
uses(Garage::class)->in(__DIR__ . '/Unit');
uses(Referee::class)->in(__DIR__);
uses(Stadium::class)->in($folder);
uses(Kit::class)->in('Feature', $other);`;
    const fns = await new PhpExtractor().extractFunctions(await parseSource(SRC, "php" as any, "tests/Pest.php"), SRC);
    expect(fns.map((f) => [f.name, f.testCase!.under])).toEqual([["uses Garage in Unit", ["Unit"]], ["uses Referee in .", ["."]]]);
  });

  it("keeps held calls where the walk found them when a case adds dataset calls", async () => {
    const SRC = `<?php
test('x', function () { $b = new Buffer(); expect($b->a())->and($b->toString())->toBe(1); })->with(fn () => [Club::make()]);`;
    const fns = await new PhpExtractor().extractFunctions(await parseSource(SRC, "php" as any, "tests/a.php"), SRC);
    const names = fns[0]!.calls.map((c) => c.name);
    expect(names.indexOf("Club.make")).toBe(names.length - 1);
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
