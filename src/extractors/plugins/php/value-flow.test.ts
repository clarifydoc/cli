/**
 * PHP value flow: a function value through locals, parameters, properties, returns and handler lists to the
 * call that runs it, through the real per-file pipeline and the linker. Every case keeps a same-named decoy.
 */
import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { analyzeFile } from "../../../core/file-analyzer.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis } from "../../../types/analysis.js";

async function analyzeAll(files: Record<string, string>): Promise<FileAnalysis[]> {
  const root = await mkdtemp(join(tmpdir(), "php-vf-"));
  const out = await mkdtemp(join(tmpdir(), "php-vf-out-"));
  const analyses: FileAnalysis[] = [];
  for (const [rel, src] of Object.entries(files)) {
    await mkdir(join(root, dirname(rel)), { recursive: true });
    await writeFile(join(root, rel), src);
  }
  for (const rel of Object.keys(files)) {
    const result = await analyzeFile({
      file: { absolutePath: join(root, rel), relativePath: rel, language: "php" },
      frameworkIds: [], projectId: "root", outputOpts: { outputDir: out, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(),
    } as never);
    analyses.push(result!.analysis);
  }
  return analyses;
}

/** The value-flow links as `source@line call -> target`. */
async function flow(files: Record<string, string>): Promise<string[]> {
  const analyses = await analyzeAll(files);
  return buildSymbolLinks(analyses)
    .filter((l) => l.strategy === "value-flow")
    .map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
    .sort();
}

// Decoys: a same-named function in another file, which no name tier may pick for a held value.
const decoys = ["<?php", "function handler() {}", "function cb() {}", "function onSave() {}", "function save() {}", "function saveClub() {}", "function refreshTable() {}", "function kickOff() {}", "function closeMatch() {}", "class Season { public static function close() {} public function save() {} }", ""].join("\n");

describe("PHP value flow: the matrix", () => {
  it("a string callable in a local, copied, handed to a wrapper and invoked there", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Runner.php": ["<?php", "function run($cb) {", "    $handler = $cb;", "    $handler(1);", "}", ""].join("\n"),
      "src/Club.php": ["<?php", "require_once __DIR__ . '/Runner.php';", "function saveClub($c) {}", "function boot() {", "    $h = 'saveClub';", "    $g = $h;", "    run($g);", "}", ""].join("\n"),
    });
    expect(links).toEqual(["run@4 handler -> src/Club.php::saveClub"]);
  });

  it("a method callable stored in a property and run in another method", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {", "    private $onSave;", "    public function setup() {", "        $this->onSave = [$this, 'persist'];", "    }",
        "    public function fire() {", "        ($this->onSave)();", "        call_user_func($this->onSave, 1);", "    }", "    public function persist() {}", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "Club.fire@8 this.onSave -> src/Club.php::Club.persist",
      "Club.fire@9 call_user_func -> src/Club.php::Club.persist",
    ]);
  });

  it("a callable returned from a factory and invoked by the caller", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function saveClub() {}", "function makeHandler() {", "    return 'saveClub';", "}",
        "function boot() {", "    $cb = makeHandler();", "    $cb();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["boot@8 cb -> src/Club.php::saveClub"]);
  });

  it("a map of handlers invoked by key and by element", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function saveClub() {}", "function retireClub() {}", "function boot($k) {",
        "    $handlers = ['save' => 'saveClub', 'retire' => 'retireClub'];",
        "    $handlers['save']();", "    $handlers[k]();", "    foreach ($handlers as $fn) { $fn(); }", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "boot@6 handlers[save] -> src/Club.php::saveClub",
      "boot@7 handlers[k] -> src/Club.php::retireClub",
      "boot@7 handlers[k] -> src/Club.php::saveClub",
      "boot@8 fn -> src/Club.php::retireClub",
      "boot@8 fn -> src/Club.php::saveClub",
    ]);
  });

  it("a list property of handlers filled by append and run by element", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Bus.php": [
        "<?php", "class Bus {", "    private $listeners = [];", "    public function on() {", "        $this->listeners[] = [$this, 'persist'];", "    }",
        "    public function emit() {", "        foreach ($this->listeners as $l) { $l(); }", "    }", "    public function persist() {}", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Bus.emit@8 l -> src/Bus.php::Bus.persist"]);
  });
});

describe("PHP value flow: callable shapes", () => {
  it("first-class callable syntax, static and instance", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {", "    public static function save() {}", "    public function retire() {}",
        "    public function go() {", "        $a = Club::save(...);", "        $b = $this->retire(...);", "        $a();", "        $b();", "    }", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Club.go@8 a -> src/Club.php::Club.save", "Club.go@9 b -> src/Club.php::Club.retire"]);
  });

  it("Closure::fromCallable, [Club::class, 'save'] and 'Club::save'", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {", "    public static function save() {}", "    public function retire() {}", "}", "",
      ].join("\n"),
      "src/Boot.php": [
        "<?php", "function boot() {", "    $a = Closure::fromCallable([Club::class, 'save']);", "    $b = 'Club::save';", "    $a();", "    $b();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["boot@5 a -> src/Club.php::Club.save", "boot@6 b -> src/Club.php::Club.save"]);
  });

  it("call_user_func_array and array_map run the callback argument", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function saveClub() {}", "function boot($xs) {", "    $cb = 'saveClub';", "    call_user_func_array($cb, [1]);", "    array_map($cb, $xs);", "    array_walk($xs, 'saveClub');", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "boot@5 call_user_func_array -> src/Club.php::saveClub",
      "boot@6 array_map -> src/Club.php::saveClub",
      "boot@7 array_walk -> src/Club.php::saveClub",
    ]);
  });
});

describe("PHP value flow: decoys", () => {
  it("a class with its own __invoke-free call and a namesake function link nothing for a variable call", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {", "    public function handler() {}", "    public function go($handler) {", "        $handler();", "        $this->handler();", "    }", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([]);
  });

  it("a string that names no function, and a closure, are no values", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": ["<?php", "function boot() {", "    $a = 'active';", "    $b = function () { return 1; };", "    $a();", "    $b();", "}", ""].join("\n"),
    });
    expect(links).toEqual([]);
  });

  it("a callback hidden by a closure's own parameter is not the outer variable", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": ["<?php", "function saveClub() {}", "function boot($xs) {", "    $cb = 'saveClub';", "    array_map(function ($cb) { $cb(); }, $xs);", "}", ""].join("\n"),
    });
    expect(links).toEqual([]);
  });
});

describe("PHP value flow: closures held in a value", () => {
  it("a local arrow function handed to a wrapper that runs its parameter", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Runner.php": ["<?php", "function run($cb) {", "    $cb();", "}", ""].join("\n"),
      "src/Club.php": ["<?php", "require_once __DIR__ . '/Runner.php';", "function refreshTable() {}", "function boot() {", "    $cb = fn() => refreshTable();", "    run($cb);", "}", ""].join("\n"),
    });
    expect(links).toEqual(["run@3 cb -> src/Club.php::refreshTable"]);
  });

  it("a closure written in the argument list, and its $this call", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {", "    public function save() {}", "    public function boot() {", "        $this->run(function () { $this->save(); });", "    }",
        "    public function run($cb) {", "        $cb();", "    }", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Club.run@8 cb -> src/Club.php::Club.save"]);
  });

  it("a property holding a closure, run in another method; a static call keeps its class", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Season.php": ["<?php", "class Season {", "    public static function close() {}", "}", ""].join("\n"),
      "src/Club.php": [
        "<?php", "class Club {", "    private $onDone;", "    public function setup() {", "        $this->onDone = fn() => Season::close();", "    }",
        "    public function finish() {", "        ($this->onDone)();", "    }", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Club.finish@8 this.onDone -> src/Season.php::Season.close"]);
  });

  it("an array of closures run by key", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function kickOff() {}", "function whistle() {}", "function boot($key) {",
        "    $actions = ['a' => fn() => kickOff(), 'b' => function () { whistle(); }];", "    $actions['a']();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["boot@6 actions[a] -> src/Club.php::kickOff"]);
  });

  it("a factory returning a closure, run by the caller", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function closeMatch() {}", "function makeHandler() {", "    return fn() => closeMatch();", "}",
        "function boot() {", "    $cb = makeHandler();", "    $cb();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["boot@8 cb -> src/Club.php::closeMatch"]);
  });

  it("a closure that runs a held value hands on what it holds", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function saveClub() {}", "function boot() {", "    $onDone = 'saveClub';", "    $cb = fn() => $onDone();", "    $cb();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["boot@5 onDone -> src/Club.php::saveClub", "boot@6 cb -> src/Club.php::saveClub"]);
  });

  it("more than four calls state nothing", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function a1() {}", "function a2() {}", "function a3() {}", "function a4() {}", "function a5() {}",
        "function boot() {", "    $cb = function () { a1(); a2(); a3(); a4(); a5(); };", "    $cb();", "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([]);
  });

  it("a closure calling four project methods and three library calls links all four", async () => {
    const body = (n: number): string[] => [
      "<?php", "function a1() {}", "function a2() {}", "function a3() {}", "function a4() {}", "function a5() {}",
      "function boot($logger, $x) {",
      `    $cb = function () use ($logger, $x) { a1(); a2(); a3(); ${n === 5 ? "a4(); a5();" : "a4();"} $logger->info('x'); array_keys($x); $x->foo(); vendorLog(); };`,
      "    $cb();", "}", "",
    ];
    const four = await flow({ "decoys.php": ["<?php", "function a1() {}", "function a2() {}", "function a3() {}", "function a4() {}", ""].join("\n"), "src/Club.php": body(4).join("\n") });
    expect(four).toEqual(["boot@9 cb -> src/Club.php::a1", "boot@9 cb -> src/Club.php::a2", "boot@9 cb -> src/Club.php::a3", "boot@9 cb -> src/Club.php::a4"]);
    const five = await flow({ "decoys.php": decoys, "src/Club.php": body(5).join("\n") });
    expect(five).toEqual([]);
  });

  it("a closure running three held values and calling a project function is not over the cap", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function a1() {}", "function a2() {}", "function a3() {}", "function a4() {}",
        "function boot() {", "    $x = 'a1'; $y = 'a2'; $z = 'a3';",
        "    $cb = function () use ($x, $y, $z) { $x(); $y(); $z(); a4(); };", "    $cb();", "}", "",
      ].join("\n"),
    });
    expect(links).toContain("boot@9 cb -> src/Club.php::a4");
    expect(links).toContain("boot@9 cb -> src/Club.php::a1");
  });

  it("a call on the closure's own parameter, a builtin and an untyped receiver state nothing", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "function boot($player) {",
        "    $a = fn($club) => $club->save();", "    $a(1);",
        "    $b = fn($x) => strlen($x);", "    $b(1);",
        "    $c = fn() => $player->save();", "    $c();",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([]);
  });

  it("a closure given to array_map is a block, not a value", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": ["<?php", "function refreshTable() {}", "function boot($xs) {", "    array_map(fn($x) => refreshTable(), $xs);", "}", ""].join("\n"),
    });
    expect(links).toEqual([]);
  });

  it("binds a named argument to the formal of that name, never by position", async () => {
    const links = await flow({
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function onFullTime() {}",
        "    public function onKickoff() {}",
        "    public function onWhistle() {}",
        "    public function plan() {",
        "        schedule(callback: $this->onFullTime(...));",
        "        scheduleBy(when: 2, callback: [$this, 'onKickoff']);",
        "        schedule(unknown: $this->onWhistle(...));",
        "        later(callback: $this->onWhistle(...));",
        "    }",
        "    public function arm($when = null, callable $callback = null) { $callback(); }",
        "    public function plan2() { $this->arm(callback: $this->onWhistle(...)); }",
        "}",
        "function schedule($when = null, callable $callback = null) {", "    $callback();", "}",
        "function scheduleBy($when = null, callable $callback = null) {", "    $callback();", "}",
        "function later($callback = null) {", "    $callback();", "}", "",
      ].join("\n"),
    });
    expect(links).toContain("schedule@16 callback -> src/Club.php::Club.onFullTime");
    expect(links).toContain("scheduleBy@19 callback -> src/Club.php::Club.onKickoff");
    expect(links.filter((l) => l.includes("::Club.onWhistle"))).toEqual(["Club.arm@12 callback -> src/Club.php::Club.onWhistle", "later@22 callback -> src/Club.php::Club.onWhistle"]);
  });
});

describe("PHP value flow: a closure written as an argument", () => {
  it("named and positional closures and arrow functions reach the callee's call; a call on the closure's parameter does not", async () => {
    const links = await flow({
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function onFullTime() {}",
        "    public function onKickoff() {}",
        "    public function onWhistle() {}",
        "    public function onPenalty() {}",
        "    public function decoy() {}",
        "    public function plan($player) {",
        "        $this->runA(callback: fn() => $this->onFullTime());",
        "        $this->runB(function () use ($player) {",
        "            $player->promote();",
        "            $this->onKickoff();",
        "        });",
        "        $this->runC(static fn() => self::onWhistle());",
        "        $this->runD(callback: fn($p) => $p->decoy());",
        "    }",
        "    public function runA(callable $callback = null) {", "        $callback();", "    }",
        "    public function runB(callable $callback) {", "        $callback();", "    }",
        "    public function runC(callable $callback) {", "        call_user_func($callback);", "    }",
        "    public function runD(callable $callback = null) {", "        $callback(1);", "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links.map((l) => l.replace(/^Club\.run(\w)@\d+ \S+ -> src\/Club\.php::Club\./, "$1 "))).toEqual(["A onFullTime", "B onKickoff", "C onWhistle"]);
  });
});

describe("PHP value flow: top-level code and lists handed to a parameter", () => {
  it("a script storing a callable at the top and running it later links to the stored function, never a namesake", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "other/Match.php": ["<?php", "function kickOff() {}", ""].join("\n"),
      "public/index.php": ["<?php", "function kickOff() {}", "$go = 'kickOff';", "$again = $go;", "$again();", ""].join("\n"),
    });
    expect(links).toEqual(["<setup>@5 again -> public/index.php::kickOff"]);
  });

  it("a list of closures passed to a method that loops over it reaches each closure's call; a namesake does not", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function persist() {}",
        "    public function runAll(array $list) {", "        foreach ($list as $h) { $h(); }", "    }",
        "    public function boot() {", "        $handlers = [fn() => $this->persist()];", "        $this->runAll($handlers);", "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Club.runAll@5 h -> src/Club.php::Club.persist"]);
  });

  it("a list handed on through two methods and a list nothing writes", async () => {
    const links = await flow({
      "decoys.php": decoys,
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function persist() {}",
        "    public function runAll(array $list) {", "        foreach ($list as $h) { $h(); }", "    }",
        "    public function relay(array $items) {", "        $this->runAll($items);", "    }",
        "    public function boot($other) {", "        $handlers = [[$this, 'persist']];", "        $this->relay($handlers);", "        $this->relay($other);", "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual(["Club.runAll@5 h -> src/Club.php::Club.persist"]);
  });
});

describe("PHP value flow: $this->$m() runs the methods the name is written as", () => {
  const rival = ["<?php", "class Rival {", "    public function sign() {}", "    public function book() {}", "    public function audit() {}", "}", ""].join("\n");

  it("a literal list of the class's own method names, through a local and in the foreach", async () => {
    const links = await flow({
      "src/Rival.php": rival,
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function sign() {}",
        "    public function book() {}",
        "    public function audit() {}",
        "    public function run() {",
        "        $tasks = ['sign', 'book'];",
        "        foreach ($tasks as $task) {", "            $this->$task();", "        }",
        "    }",
        "    public function runInline() {",
        "        foreach (array('audit') as $m) $this->$m();",
        "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "Club.run@9 this.$task -> src/Club.php::Club.book",
      "Club.run@9 this.$task -> src/Club.php::Club.sign",
      "Club.runInline@13 this.$m -> src/Club.php::Club.audit",
    ]);
  });

  it("a name built at run time, a parameter and another receiver reach nothing", async () => {
    const links = await flow({
      "src/Rival.php": rival,
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function sign() {}",
        "    public function install($ext, $m) {",
        "        $name = \"install_$ext\";",
        "        $this->$name();",
        "        $this->$m();",
        "        $rival = new Rival();",
        "        $other = 'sign';",
        "        $rival->$other();",
        "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([]);
  });
});

describe("PHP value flow: $this->$m() follows the last straight-line write", () => {
  it("a later non-literal write clears the names and a later literal replaces them; a branch unions", async () => {
    const links = await flow({
      "src/Club.php": [
        "<?php", "class Club {",
        "    public function sign() {}",
        "    public function book() {}",
        "    public function audit() {}",
        "    public function cleared() {",
        "        $m = 'sign';",
        "        $m = $this->pick();",
        "        $this->$m();",
        "    }",
        "    public function replaced() {",
        "        $m = 'sign';",
        "        $m = 'book';",
        "        $this->$m();",
        "    }",
        "    public function branched($x) {",
        "        $m = 'audit';",
        "        if ($x) { $m = 'sign'; }",
        "        $this->$m();",
        "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "Club.branched@19 this.$m -> src/Club.php::Club.audit",
      "Club.branched@19 this.$m -> src/Club.php::Club.sign",
      "Club.replaced@14 this.$m -> src/Club.php::Club.book",
    ]);
  });
});

describe("PHP value flow: $this->$m() over a list the class holds in a property", () => {
  const rival = ["<?php", "class Rival {", "    public function sign() {}", "    public function audit() {}", "}", ""].join("\n");

  it("a property initialised with a literal list of names, read through $this", async () => {
    const links = await flow({
      "src/Rival.php": rival,
      "src/Club.php": [
        "<?php", "class Club {",
        "    protected $tasks = array('sign', 'book');",
        "    public $stages = ['audit'];",
        "    public function sign() {}",
        "    public function book() {}",
        "    public function audit() {}",
        "    public function run() {",
        "        foreach ($this->tasks as $task) {", "            $this->$task();", "        }",
        "    }",
        "    public function stage() {",
        "        $list = $this->stages;",
        "        foreach ($list as $s) $this->$s();",
        "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([
      "Club.run@10 this.$task -> src/Club.php::Club.book",
      "Club.run@10 this.$task -> src/Club.php::Club.sign",
      "Club.stage@15 this.$s -> src/Club.php::Club.audit",
    ]);
  });

  it("a property another class holds, a computed initializer or a property the method reassigns reach nothing", async () => {
    const links = await flow({
      "src/Rival.php": rival,
      "src/Club.php": [
        "<?php", "class Club {",
        "    public $built;", "    public $reset = ['sign'];",
        "    public function __construct(public Rival $rival) { $this->built = ['sign']; }",
        "    public function sign() {}",
        "    public function audit() {}",
        "    public function other() {",
        "        foreach ($this->rival->tasks as $t) $this->$t();",
        "    }",
        "    public function built() {",
        "        foreach ($this->built as $t) $this->$t();",
        "    }",
        "    public function reset() {",
        "        $this->reset = $this->load();",
        "        foreach ($this->reset as $t) $this->$t();",
        "    }",
        "}", "",
      ].join("\n"),
    });
    expect(links).toEqual([]);
  });
});
