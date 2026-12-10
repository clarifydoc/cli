/**
 * Java / Kotlin value flow: a method reference travelling through locals, parameters, fields, returns and
 * collections to the call that runs it (`task.run()`, `cb()`, `f.invoke()`), through the real per-file pipeline and
 * the linker. Every positive has a same-named decoy (an ordinary class with its own `run()`) that must link nothing.
 */
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import type { FileAnalysis, Language } from "../../../types/analysis.js";
import { collectionVerdict, functionTypeVerdict } from "./value-flow.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

async function analyzeAll(files: Record<string, string>, language: Language): Promise<FileAnalysis[]> {
  return analyzeEach(files, { language: (rel) => (rel.endsWith(".java") ? "java" : language) });
}

/** `source: callName -> target` for every value-flow link, and every link a decoy might have drawn. */
function links(analyses: FileAnalysis[], strategy?: string): string[] {
  return buildSymbolLinks(analyses)
    .filter((l) => (strategy ? l.strategy === strategy : true) && l.sourceSymbol !== "(reference)")
    .map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetFile.split("/").pop()}::${l.targetSymbol}${l.strategy === "value-flow" ? "" : ` [${l.strategy}]`}`)
    .sort();
}

describe("function types", () => {
  it("tells functions from ordinary types", () => {
    expect(functionTypeVerdict("Runnable")).toBe(true);
    expect(functionTypeVerdict("java.util.function.Supplier<Club>")).toBe(true);
    expect(functionTypeVerdict("() -> Unit")).toBe(true);
    expect(functionTypeVerdict("(() -> Unit)?")).toBe(true);
    expect(functionTypeVerdict("suspend (Club) -> Unit")).toBe(true);
    expect(functionTypeVerdict("Worker")).toBe(false);
    expect(functionTypeVerdict("List<() -> Unit>")).toBe(false);
    expect(collectionVerdict("List<Runnable>")).toBe(true);
    expect(collectionVerdict("Map<String, () -> Unit>")).toBe(true);
    expect(collectionVerdict("Runnable[]")).toBe(true);
    expect(collectionVerdict("List<Club>")).toBe(false);
  });
});

describe("Java method references", () => {
  const files = {
    "league/Club.java": [
      "package league;",
      "import java.util.*;",
      "import java.util.function.*;",
      "public class Club {",
      "    private final Runnable task = this::save;",
      "    private Runnable later;",
      "    private final List<Runnable> handlers = new ArrayList<>();",
      "    void save() { }",
      "    void load() { }",
      "    void bench() { }",
      "    void wire() {",
      "        Runnable r = this::save;",
      "        Runnable q = r;",
      "        runIt(q);",
      "        this.later = this::load;",
      "        handlers.add(this::save);",
      "        handlers.add(this::load);",
      "    }",
      "    void runIt(Runnable w) { w.run(); }",
      "    void fire() { later.run(); task.run(); }",
      "    void all() { for (Runnable h : handlers) h.run(); }",
      "    Runnable factory() { return this::load; }",
      "    void use() { Runnable f = factory(); f.run(); }",
      "    void bound() { Club c = new Club(); Runnable z = c::save; z.run(); }",
      "    void unbound(Club c) { Consumer<Club> cc = Club::load; cc.accept(c); }",
      "    void make() { Supplier<Club> mk = Club::new; mk.get(); }",
      "}",
      "",
    ].join("\n"),
    "league/Task.java": ["package league;", "public class Task {", "    public void run() { }", "    public void get() { }", "}", ""].join("\n"),
    "league/Anon.java": [
      "package league;",
      "public class Anon {",
      "    void make() { Runnable handler = new Runnable() { public void run() { } }; handler.run(); }",
      "    void own() { Runnable r = new Task(); r.run(); }",
      "}",
      "",
    ].join("\n"),
    "league/Roster.java": [
      "package league;",
      "public class Roster {",
      "    void drill() { Task t = new Task(); t.run(); }",
      "    void bare(Task t) { var other = t; other.run(); }",
      "}",
      "",
    ].join("\n"),
  };

  it("follows a method reference to the call that runs it", async () => {
    const out = links(await analyzeAll(files, "java"), "value-flow");
    expect(out).toEqual([
      "Club.all: h.run -> Club.java::Club.load",
      "Club.all: h.run -> Club.java::Club.save",
      "Club.bound: z.run -> Club.java::Club.save",
      "Club.fire: later.run -> Club.java::Club.load",
      "Club.fire: task.run -> Club.java::Club.save",
      "Club.make: mk.get -> Club.java::Club",
      "Club.runIt: w.run -> Club.java::Club.save",
      "Club.unbound: cc.accept -> Club.java::Club.load",
      "Club.use: f.run -> Club.java::Club.load",
    ]);
  });

  it("never links a held-function call to a namesake, and leaves ordinary receivers alone", async () => {
    const all = links(await analyzeAll(files, "java"));
    // The functional-interface calls reach no `Task.run` / `Task.get`.
    expect(all.filter((l) => /^Club\.(runIt|fire|all|use|bound|unbound|make):/.test(l) && /Task\./.test(l))).toEqual([]);
    // An ordinary class's own `run()` still links by its receiver's type.
    expect(all).toContain("Roster.drill: t.run -> Task.java::Task.run [injection]");
    expect(all).toContain("Roster.bare: other.run -> Task.java::Task.run [injection]");
    expect(all.filter((l) => l.startsWith("Roster.") && l.includes("value-flow"))).toEqual([]);
    // A functional-interface local initialized by an object keeps the receiver path of the object it is.
    expect(all.filter((l) => l.startsWith("Anon.make: handler.run"))).toHaveLength(1);
    expect(links(await analyzeAll(files, "java"), "value-flow").filter((l) => l.startsWith("Anon."))).toEqual([]);
  });
});

describe("Kotlin callable references", () => {
  const files = {
    "league/Squad.kt": [
      "package league",
      "class Squad(private val onWhistle: () -> Unit) {",
      "    val handlers = listOf(::save, ::load)",
      "    val table = mapOf(\"save\" to ::save)",
      "    private var cb: () -> Unit = ::save",
      "    fun save() {}",
      "    fun load() {}",
      "    fun bench() {}",
      "    fun go() {",
      "        val f = ::save",
      "        val g = f",
      "        g()",
      "        f.invoke()",
      "        for (h in handlers) h()",
      "        table[\"save\"]?.invoke()",
      "        wrap(::load)",
      "        cb()",
      "        onWhistle()",
      "    }",
      "    fun wrap(fn: () -> Unit) { fn() }",
      "    fun mk(): () -> Unit = ::load",
      "    fun use() { val m = mk(); m() }",
      "}",
      "fun build() { Squad(::helper) }",
      "fun helper() {}",
      "",
    ].join("\n"),
    "league/Task.kt": ["package league", "class Task { fun invoke() {}; fun g() {}; fun fn() {}; fun cb() {}; fun m() {} }", ""].join("\n"),
  };

  it("follows a callable reference to the call that runs it", async () => {
    const out = links(await analyzeAll(files, "kotlin"), "value-flow");
    expect(out).toEqual([
      "Squad.go: cb -> Squad.kt::Squad.save",
      "Squad.go: f.invoke -> Squad.kt::Squad.save",
      "Squad.go: g -> Squad.kt::Squad.save",
      "Squad.go: h -> Squad.kt::Squad.load",
      "Squad.go: h -> Squad.kt::Squad.save",
      "Squad.go: onWhistle -> Squad.kt::helper",
      "Squad.go: table[\"save\"]?.invoke -> Squad.kt::Squad.save",
      "Squad.use: m -> Squad.kt::Squad.load",
      "Squad.wrap: fn -> Squad.kt::Squad.load",
    ]);
  });

  it("does not hand a function-typed call to a namesake", async () => {
    const all = links(await analyzeAll(files, "kotlin"));
    expect(all.filter((l) => /^Squad\./.test(l) && /Task\./.test(l))).toEqual([]);
  });
});

describe("Kotlin lambdas as values", () => {
  const files = {
    "league/Club.kt": ["package league", "class Club { fun save() {} }", ""].join("\n"),
    "league/Match.kt": [
      "package league",
      "class Match(private val club: Club) {",
      "    private var onDone: () -> Unit = { refreshTable() }",
      "    private val handlers = mutableMapOf<String, () -> Unit>()",
      "    fun kickOff() {}",
      "    fun closeMatch() {}",
      "    fun refreshTable() {}",
      "    fun wire() {",
      "        val cb = { kickOff() }",
      "        cb()",
      "        wrapIt { club.save() }",
      "        handlers[\"close\"] = { closeMatch() }",
      "        val again: () -> Unit = { onDone() }",
      "        again()",
      "    }",
      "    fun wrapIt(w: () -> Unit) { w() }",
      "    fun finish() { onDone() }",
      "    fun dispatch() { handlers[\"close\"]?.invoke() }",
      "    fun factory(): () -> Unit { return { closeMatch() } }",
      "    fun use() { val f = factory(); f() }",
      "    fun many() { val m = { kickOff(); closeMatch(); refreshTable(); wire(); finish() }; m() }",
      "    fun viaIt() { val c: (Club) -> Unit = { it.save() }; c(club) }",
      "    fun viaBare() { val h: (() -> Unit) -> Unit = { fn -> fn() }; h { kickOff() } }",
      "    fun viaNamed() { val c: (Club) -> Unit = { x -> x.save() }; c(club) }",
      "}",
      "",
    ].join("\n"),
    "league/Decoy.kt": ["package league", "class Decoy { fun invoke() {}; fun kickOff() {}; fun closeMatch() {}; fun refreshTable() {}; fun save() {}; fun w() {}; fun cb() {}; fun f() {}; fun m() {}; fun c() {}; fun again() {}; fun fn() {} }", ""].join("\n"),
  };

  it("makes a lambda stand for the functions its body calls", async () => {
    const out = links(await analyzeAll(files, "kotlin"), "value-flow");
    expect(out).toEqual([
      // a map of lambdas read by key, a field initializer, a factory's result, a local lambda
      "Match.dispatch: handlers[\"close\"]?.invoke -> Match.kt::Match.closeMatch",
      "Match.finish: onDone -> Match.kt::Match.refreshTable",
      "Match.use: f -> Match.kt::Match.closeMatch",
      "Match.wire: cb -> Match.kt::Match.kickOff",
      // a lambda that runs a held function holds what it holds (and `onDone()` itself runs the initializer's lambda)
      "Match.wire: again -> Match.kt::Match.refreshTable",
      "Match.wire: onDone -> Match.kt::Match.refreshTable",
      // a trailing lambda handed to a wrapper that runs its parameter
      "Match.wrapIt: w -> Club.kt::Club.save",
    ].sort());
    // Five calls, and a call on the lambda's own parameter (implicit `it` or named), state nothing.
    expect(out.filter((l) => /^Match\.(many|viaIt|viaNamed|viaBare):/.test(l))).toEqual([]);
    expect(out.filter((l) => l.includes("Decoy"))).toEqual([]);
  });
});

describe("Java lambdas as values", () => {
  const files = {
    "league/Club.java": ["package league;", "public class Club {", "    public void save() { }", "}", ""].join("\n"),
    "league/Match.java": [
      "package league;",
      "import java.util.*;",
      "import java.util.function.*;",
      "public class Match {",
      "    private Runnable onDone;",
      "    private final Map<String, Runnable> handlers = new HashMap<>();",
      "    private final Runnable kick = () -> kickOff();",
      "    void kickOff() { }",
      "    void closeMatch() { }",
      "    void refreshTable() { }",
      "    void wire(Club club) {",
      "        Runnable r = () -> club.save();",
      "        wrapIt(r);",
      "        this.onDone = () -> refreshTable();",
      "        handlers.put(\"close\", () -> closeMatch());",
      "        Runnable chained = () -> onDone.run();",
      "        chained.run();",
      "    }",
      "    void wrapIt(Runnable w) { w.run(); }",
      "    void finish() { onDone.run(); kick.run(); }",
      "    void dispatch() { handlers.get(\"close\").run(); }",
      "    Runnable factory() { return () -> closeMatch(); }",
      "    void use() { Runnable f = factory(); f.run(); }",
      "    void many() { Runnable m = () -> { kickOff(); closeMatch(); refreshTable(); wire(null); finish(); }; m.run(); }",
      "    void pair() { Runnable m = () -> { kickOff(); closeMatch(); }; m.run(); }",
      "    void viaParam() { Consumer<Club> c = club -> club.save(); c.accept(null); }",
      "    void constructed() { Runnable t = () -> new Club(); t.run(); }",
      "}",
      "",
    ].join("\n"),
    "league/Decoy.java": [
      "package league;",
      "public class Decoy {",
      "    public void run() { }",
      "    public void kickOff() { }",
      "    public void closeMatch() { }",
      "    public void refreshTable() { }",
      "    public void save() { }",
      "}",
      "",
    ].join("\n"),
  };

  it("makes a lambda stand for the functions its body calls", async () => {
    const out = links(await analyzeAll(files, "java"), "value-flow");
    expect(out).toEqual([
      // a map of lambdas read by key, a field a lambda was assigned to, a field initializer, a factory's result
      "Match.dispatch: handlers.get(\"close\").run -> Match.java::Match.closeMatch",
      "Match.finish: kick.run -> Match.java::Match.kickOff",
      "Match.finish: onDone.run -> Match.java::Match.refreshTable",
      "Match.use: f.run -> Match.java::Match.closeMatch",
      // a lambda that runs a held function holds what it holds
      "Match.wire: chained.run -> Match.java::Match.refreshTable",
      // `onDone.run()` inside the local lambda is a call of `wire` itself now (the lambda is read on its behalf), as in Kotlin
      "Match.wire: onDone.run -> Match.java::Match.refreshTable",
      // a lambda handed to a wrapper that runs its parameter; a body of two calls is both of them
      "Match.wrapIt: w.run -> Club.java::Club.save",
      "Match.pair: m.run -> Match.java::Match.closeMatch",
      "Match.pair: m.run -> Match.java::Match.kickOff",
    ].sort());
    // Five calls, a call on the lambda's own parameter and a construction state nothing; the namesake is never reached.
    expect(out.filter((l) => /^Match\.(many|viaParam|constructed):/.test(l))).toEqual([]);
    expect(out.filter((l) => l.includes("Decoy"))).toEqual([]);
  });
});

describe("Java lambda bound to a local: its calls are the method's", () => {
  const files = {
    "league/Club.java": ["package league;", "public class Club {", "    public void save() { }", "}", ""].join("\n"),
    "league/Match.java": [
      "package league;",
      "public class Match {",
      "    private final Runnable kick = () -> kickOff();",
      "    void kickOff() { }",
      "    void wire(Club club) {",
      "        Runnable r = () -> club.save();",
      "        runIt(r);",
      "    }",
      "    void runIt(Runnable w) { w.run(); }",
      "}",
      "",
    ].join("\n"),
    "league/Decoy.java": ["package league;", "public class Decoy {", "    public void save() { }", "    public void kickOff() { }", "}", ""].join("\n"),
  };

  it("records the lambda's calls on the enclosing method and links them", async () => {
    const analyses = await analyzeAll(files, "java");
    const match = analyses.find((a) => a.filePath.endsWith("Match.java"));
    const wire = match?.classes.flatMap((c) => c.methods).find((m) => m.name === "wire");
    expect(wire?.calls.filter((c) => c.name === "club.save").map((c) => c.line)).toEqual([6]);
    const out = links(analyses, "value-flow");
    expect(out).toContain("Match.runIt: w.run -> Club.java::Club.save");
    expect(out.filter((l) => l.includes("Decoy"))).toEqual([]);
  });
});

describe("calls into a library state no argument facts", () => {
  /** The `call` of every `arg` fact the named member states. */
  const argCalls = (a: FileAnalysis, member: string): string[] =>
    [...a.functions, ...a.classes.flatMap((c) => c.methods ?? [])]
      .filter((f) => f.name === member)
      .flatMap((f) => (f.valueFlow ?? []).filter((v) => v.kind === "arg").map((v) => (v as { call: string }).call))
      .sort();

  it("Java: a statically imported route DSL states none, a project function still links, a declared `post` is the project's", async () => {
    const analyses = await analyzeAll(
      {
        "league/Table.java": ["package league;", "public class Table {", "    public void save() { }", "}", ""].join("\n"),
        "league/Routes.java": [
          "package league;",
          "import static spark.Spark.*;",
          "public class Routes {",
          "    private final Table table = new Table();",
          "    static void register(Runnable r) { r.run(); }",
          "    static void post(String path, Runnable r) { r.run(); }",
          "    void wire() {",
          "        patch(\"/clubs\", () -> table.save());",
          "        register(() -> table.save());",
          "        post(\"/own\", () -> table.save());",
          "    }",
          "}",
          "",
        ].join("\n"),
        "league/Dsl.java": [
          "package league;",
          "import static spark.Spark.*;",
          "public class Dsl {",
          "    private final Table table = new Table();",
          "    void wire() {",
          "        path(\"/clubs\", () -> { after(\"/x\", (req, res) -> table.save()); });",
          "    }",
          "}",
          "",
        ].join("\n"),
        "league/Decoy.java": ["package league;", "public class Decoy {", "    public void save() { }", "}", ""].join("\n"),
      },
      "java",
    );
    const dsl = analyses.find((a) => a.filePath === "league/Dsl.java")!;
    expect(argCalls(dsl, "wire")).toEqual([]);
    const routes = analyses.find((a) => a.filePath === "league/Routes.java")!;
    // `patch` is the library's (imported, not declared); `register` and the file's own `post` are the project's.
    expect(argCalls(routes, "wire")).toEqual(["post", "register"]);
    expect(links(analyses, "value-flow").filter((l) => l.includes("Decoy"))).toEqual([]);
    expect(links(analyses, "value-flow")).toContain("Routes.register: r.run -> Table.java::Table.save");
  });

  it("Java: a receiver typed by an imported library class is a library call", async () => {
    const analyses = await analyzeAll(
      {
        "league/Table.java": ["package league;", "public class Table {", "    public void save() { }", "}", ""].join("\n"),
        "league/Server.java": [
          "package league;",
          "import io.javalin.Javalin;",
          "public class Server {",
          "    void wire(Javalin app, Table table) {",
          "        app.after(\"/x\", ctx -> table.save());",
          "        Javalin.create(config -> table.save());",
          "    }",
          "}",
          "",
        ].join("\n"),
        "league/Garage.java": [
          "package league;",
          "public class Garage {",
          "    void wire(Table app, Table table) {",
          "        app.after(\"/x\", ctx -> table.save());",
          "    }",
          "}",
          "",
        ].join("\n"),
      },
      "java",
    );
    expect(argCalls(analyses.find((a) => a.filePath === "league/Server.java")!, "wire")).toEqual([]);
    // The same shape on a project-typed receiver keeps its fact.
    expect(argCalls(analyses.find((a) => a.filePath === "league/Garage.java")!, "wire")).toEqual(["app.after"]);
  });

  it("Kotlin: routing { post(...) { } } states nothing, while a project function taking a lambda still links", async () => {
    const analyses = await analyzeAll(
      {
        "league/Table.kt": ["package league", "class Table { fun save() { } }", ""].join("\n"),
        "league/Routes.kt": [
          "package league",
          "import io.ktor.server.routing.routing",
          "import io.ktor.server.routing.post",
          "fun register(r: () -> Unit) { r() }",
          "fun Table.wire() {",
          "    routing {",
          "        post(\"/x\", { save() })",
          "    }",
          "    register { save() }",
          "}",
          "",
        ].join("\n"),
        "league/Decoy.kt": ["package league", "class Decoy { fun save() { } }", ""].join("\n"),
        "league/Own.kt": [
          "package league",
          "fun post(path: String, r: () -> Unit) { r() }",
          "fun Table.own() { post(\"/y\", { save() }) }",
          "",
        ].join("\n"),
      },
      "kotlin",
    );
    expect(argCalls(analyses.find((a) => a.filePath === "league/Routes.kt")!, "wire")).toEqual(["register"]);
    // A `post` the file declares (no library import) is the project's.
    expect(argCalls(analyses.find((a) => a.filePath === "league/Own.kt")!, "own")).toEqual(["post"]);
  });

  it("a wildcard import never makes a same-file class or a same-package function a library's (real-repo FP)", async () => {
    const analyses = await analyzeAll(
      {
        "league/Table.kt": ["package league", "class Table { fun save() { } }", "fun register(r: () -> Unit) { r() }", ""].join("\n"),
        "league/Fetcher.kt": [
          "package league",
          "import kotlinx.coroutines.*",
          "class Fetcher(private val table: Table) {",
          "    private fun onComplete() { table.save() }",
          "    fun start() {",
          "        val cb = Callback(::onComplete)",
          "        register { table.save() }",
          "    }",
          "    private class Callback(private val done: () -> Unit) { fun fire() { done() } }",
          "}",
          "",
        ].join("\n"),
        "league/Decoy.kt": ["package league", "class Decoy { fun onComplete() { } }", ""].join("\n"),
      },
      "kotlin",
    );
    expect(argCalls(analyses.find((a) => a.filePath === "league/Fetcher.kt")!, "start").sort()).toEqual(["Callback", "register"]);
  });

  it("Java: a wildcard static import of a class that extends another leaves bare calls to the project", async () => {
    const analyses = await analyzeAll(
      {
        "league/Base.java": ["package league;", "public class Base {", "    protected void later(Runnable r) { r.run(); }", "}", ""].join("\n"),
        "league/Match.java": [
          "package league;",
          "import static org.mockito.Mockito.*;",
          "public class Match extends Base {",
          "    void kickOff() { }",
          "    void wire() { later(() -> kickOff()); }",
          "}",
          "",
        ].join("\n"),
      },
      "java",
    );
    expect(argCalls(analyses.find((a) => a.filePath === "league/Match.java")!, "wire")).toEqual(["later"]);
  });
});

describe("a held lambda's cap counts project functions only (real-repo FP)", () => {
  const javaFiles = (body: string) => ({
    "league/Club.java": ["package league;", "public class Club { public void save() { } }", ""].join("\n"),
    "league/Match.java": [
      "package league;",
      "import static org.leaguelib.Stats.tally;",
      "import java.util.*;",
      "public class Match {",
      "    private final Object audit = null;",
      "    void kickOff() { }",
      "    void closeMatch() { }",
      "    void refreshTable() { }",
      "    void sendOff() { }",
      "    void swap() { }",
      `    void run1(Club club, List<Club> list) { Runnable m = () -> { ${body} }; m.run(); }`,
      "}",
      "",
    ].join("\n"),
    "league/Decoy.java": ["package league;", "public class Decoy { public void run() { } public void kickOff() { } public void closeMatch() { } public void refreshTable() { } public void sendOff() { } public void tally() { } }", ""].join("\n"),
  });
  const kotlinFiles = (body: string) => ({
    "league/Club.kt": ["package league", "class Club { fun save() {} }", ""].join("\n"),
    "league/Match.kt": [
      "package league",
      "import org.leaguelib.tally",
      "class Match {",
      "    fun kickOff() {}",
      "    fun closeMatch() {}",
      "    fun refreshTable() {}",
      "    fun sendOff() {}",
      "    fun swap() {}",
      `    fun run1(club: Club, list: List<Club>) { val m = { ${body} }; m() }`,
      "}",
      "",
    ].join("\n"),
    "league/Decoy.kt": ["package league", "class Decoy { fun invoke() {}; fun kickOff() {}; fun closeMatch() {}; fun refreshTable() {}; fun sendOff() {}; fun tally() {}; fun m() {} }", ""].join("\n"),
  });

  it("Java: four project functions beside library and unknown names link all four", async () => {
    const out = links(await analyzeAll(javaFiles("kickOff(); closeMatch(); tally(1); list.stream(); audit.record(); refreshTable(); club.save(); log.info(\"x\");"), "java"), "value-flow");
    expect(out).toEqual([
      "Match.run1: m.run -> Club.java::Club.save",
      "Match.run1: m.run -> Match.java::Match.closeMatch",
      "Match.run1: m.run -> Match.java::Match.kickOff",
      "Match.run1: m.run -> Match.java::Match.refreshTable",
    ]);
  });

  it("Java: five project functions link nothing", async () => {
    const out = links(await analyzeAll(javaFiles("kickOff(); closeMatch(); refreshTable(); sendOff(); swap(); tally(1);"), "java"), "value-flow");
    expect(out).toEqual([]);
  });

  it("Kotlin: four project functions beside library and unknown names link all four", async () => {
    const out = links(await analyzeAll(kotlinFiles("kickOff(); closeMatch(); tally(1); list.stream(); audit.record(); refreshTable(); club.save(); log.info(\"x\")"), "kotlin"), "value-flow");
    expect(out).toEqual([
      "Match.run1: m -> Club.kt::Club.save",
      "Match.run1: m -> Match.kt::Match.closeMatch",
      "Match.run1: m -> Match.kt::Match.kickOff",
      "Match.run1: m -> Match.kt::Match.refreshTable",
    ]);
  });

  it("Kotlin: five project functions link nothing", async () => {
    const out = links(await analyzeAll(kotlinFiles("kickOff(); closeMatch(); refreshTable(); sendOff(); swap(); tally(1)"), "kotlin"), "value-flow");
    expect(out).toEqual([]);
  });
});

describe("a held lambda over the cap leaves the calls of a lambda it hands a project function to that function (real-repo FP)", () => {
  // `resolveLineup(lookUp = { … })` runs `lookUp()`; the lambda's body hands lambdas to `runSafely`, a project function
  // that runs its block, and calls `benchIndex` itself. Typed through the gateway's interface, the body names five project
  // functions in all.
  const files = (body: string) => ({
    "league/Gateway.kt": [
      "package league",
      "interface LeagueGateway {",
      "    suspend fun listPlayers(): List<String>",
      "    suspend fun captainIndex(): Int?",
      "    suspend fun substitute(player: String): String?",
      "}",
      "",
    ].join("\n"),
    "league/Safe.kt": ["package league", "inline fun <T> runSafely(block: () -> T): Result<T> = try { Result.success(block()) } catch (e: Exception) { Result.failure(e) }", ""].join("\n"),
    "league/Lineup.kt": [
      "package league",
      "data class Lineup(val players: List<String>, val captain: Int?, val bench: Int?)",
      "fun benchIndex(players: List<String>, target: String?): Int? = target?.let { players.indexOf(it) }",
      "fun crowdSize(): Int = 1",
      "fun pitchLength(): Int = 2",
      "fun pitchWidth(): Int = 3",
      "fun kickOffHour(): Int = 4",
      "suspend fun resolveLineup(lookUp: suspend () -> Lineup) { lookUp() }",
      "",
    ].join("\n"),
    "league/Club.kt": [
      "package league",
      "class Club(private val gateway: LeagueGateway) {",
      "    suspend fun pickLineup(player: String) {",
      "        resolveLineup(",
      "            lookUp = {",
      ...body.split("\n").map((l) => `                ${l}`),
      "            },",
      "        )",
      "    }",
      "}",
      "",
    ].join("\n"),
    "league/Decoy.kt": ["package league", "class Decoy { fun lookUp() {}; fun runSafely() {}; fun benchIndex() {}; fun listPlayers() {} }", ""].join("\n"),
  });
  const lookUps = async (body: string) => links(await analyzeAll(files(body), "kotlin"), "value-flow").filter((l) => l.startsWith("resolveLineup: lookUp"));

  it("links the project functions the body calls itself", async () => {
    expect(await lookUps([
      "val players = runSafely { gateway.listPlayers() }.getOrElse { emptyList() }",
      "val captain = runSafely { gateway.captainIndex() }.getOrNull()",
      "val target = runSafely { gateway.substitute(player) }.getOrNull()",
      "Lineup(players, captain, benchIndex(players, target))",
    ].join("\n"))).toEqual([
      "resolveLineup: lookUp -> Lineup.kt::benchIndex",
      "resolveLineup: lookUp -> Safe.kt::runSafely",
    ]);
  });

  it("keeps every call of a body within the cap, nested ones too", async () => {
    expect(await lookUps([
      "val players = runSafely { gateway.listPlayers() }.getOrElse { emptyList() }",
      "Lineup(players, null, benchIndex(players, null))",
    ].join("\n"))).toEqual([
      "resolveLineup: lookUp -> Gateway.kt::LeagueGateway.listPlayers",
      "resolveLineup: lookUp -> Lineup.kt::benchIndex",
      "resolveLineup: lookUp -> Safe.kt::runSafely",
    ]);
  });

  it("states nothing for five project functions the body calls itself, or inside a library call's lambda", async () => {
    expect(await lookUps("val n = crowdSize() + pitchLength() + pitchWidth() + kickOffHour()\nLineup(emptyList(), n, benchIndex(emptyList(), null))")).toEqual([]);
    expect(await lookUps("val n = listOf(1).map { crowdSize() + pitchLength() + pitchWidth() + kickOffHour() }.size\nLineup(emptyList(), n, benchIndex(emptyList(), null))")).toEqual([]);
    expect(await lookUps("val n = runSafely { crowdSize() }.getOrNull()\nval m = pitchLength() + pitchWidth() + kickOffHour()\nLineup(emptyList(), n, benchIndex(emptyList(), null))")).toEqual([]);
  });
});

describe("Kotlin value flow: named arguments", () => {
  const files = {
    "league/Clock.kt": [
      "package league",
      "",
      "fun onFullTime() {}",
      "fun onKickOff() {}",
      "fun schedule(whenStart: () -> Unit, callback: () -> Unit) { callback() }",
      "fun byName() { schedule(callback = ::onFullTime, whenStart = ::onKickOff) }",
      "fun unknownName() { schedule(missing = ::onKickOff, callback = ::onFullTime) }",
      "",
    ].join("\n"),
  };
  it("binds a named argument to the formal of that name, never by position", async () => {
    const out = links(await analyzeAll(files, "kotlin"), "value-flow");
    expect(out).toContain("schedule: callback -> Clock.kt::onFullTime");
    expect(out.filter((l) => l.includes("onKickOff"))).toEqual([]);
  });
});

describe("a project class named like a JDK functional interface", () => {
  const java = {
    "league/Consumer.java": ["package league;", "public class Consumer {", "  public void accept(String who) {}", "}"].join("\n"),
    "league/Club.java": ["package league;", "public class Club {", "  void feed(Consumer c) {", "    c.accept(\"x\");", "  }", "}"].join("\n"),
    // The platform's interface, imported: still a held function, so a call on it leaves the name tiers.
    "league/Player.java": [
      "package league;",
      "import java.util.function.Consumer;",
      "public class Player {",
      "  void sign(Consumer<String> c) {",
      "    c.accept(\"x\");",
      "  }",
      "}",
    ].join("\n"),
    "league/Coach.java": ["package league;", "public class Coach {", "  void sign(java.util.function.Consumer<String> c) {", "    c.accept(\"x\");", "  }", "}"].join("\n"),
  };
  it("links a call on the project class to its method and keeps the imported or qualified interface a function (Java)", async () => {
    const l = links(await analyzeAll(java, "java"));
    expect(l.filter((x) => x.startsWith("Club.feed")).map((x) => x.replace(/ \[.*\]$/, ""))).toEqual(["Club.feed: c.accept -> Consumer.java::Consumer.accept"]);
    expect(l.filter((x) => x.startsWith("Player.") || x.startsWith("Coach."))).toEqual([]);
  });
  const kotlin = {
    "league/Consumer.kt": ["package league", "class Consumer {", "  fun accept(who: String) {}", "}"].join("\n"),
    "league/Club.kt": ["package league", "class Club {", "  fun feed(c: Consumer) {", "    c.accept(\"x\")", "  }", "}"].join("\n"),
  };
  it("the same for Kotlin", async () => {
    const l = links(await analyzeAll(kotlin, "kotlin"));
    expect(l.filter((x) => x.startsWith("Club.feed")).map((x) => x.replace(/ \[.*\]$/, ""))).toEqual(["Club.feed: c.accept -> Consumer.kt::Consumer.accept"]);
  });
});

describe("a platform function type is judged by the file's package and imports (one core question)", () => {
  const java = {
    "league/Supplier.java": ["package league;", "public class Supplier {", "  public String get() { return \"x\"; }", "}"].join("\n"),
    // An on-demand import never shadows a class of the file's own package: the project's class.
    "league/Club.java": ["package league;", "import java.util.function.*;", "public class Club {", "  void feed(Supplier s) {", "    s.get();", "  }", "}"].join("\n"),
    // Another package: the on-demand import brings the platform's in, so the call leaves the name tiers.
    "cup/Match.java": ["package cup;", "import java.util.function.*;", "public class Match {", "  void play(Supplier s) {", "    Supplier t = s;", "    t.get();", "  }", "}"].join("\n"),
    // An explicit import of the project's class from its package: not the platform's.
    "cup/Fan.java": ["package cup;", "import league.Supplier;", "public class Fan {", "  void cheer(Supplier s) {", "    s.get();", "  }", "}"].join("\n"),
  };
  it("keeps a same-package or explicitly imported project class and the platform's imported interface apart", async () => {
    const l = links(await analyzeAll(java, "java")).map((x) => x.replace(/ \[.*\]$/, ""));
    expect(l.filter((x) => x.startsWith("Club.feed"))).toEqual(["Club.feed: s.get -> Supplier.java::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Fan.cheer"))).toEqual(["Fan.cheer: s.get -> Supplier.java::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Match.play"))).toEqual([]);
  });
  it("sees a Java class of the same package from a Kotlin file", async () => {
    const l = links(await analyzeAll({
      "league/Supplier.java": java["league/Supplier.java"],
      "league/Garage.kt": ["package league", "import java.util.function.*", "class Garage {", "  fun feed(s: Supplier) {", "    s.get()", "  }", "}"].join("\n"),
    }, "kotlin")).map((x) => x.replace(/ \[.*\]$/, ""));
    expect(l.filter((x) => x.startsWith("Garage.feed"))).toEqual(["Garage.feed: s.get -> Supplier.java::Supplier.get"]);
  });
});

describe("a platform function-type name on a field, an element collection or a return is judged by core too", () => {
  const java = {
    "league/Supplier.java": ["package league;", "public class Supplier {", "  public String get() { return \"x\"; }", "}"].join("\n"),
    // The file's own package declares the name: a wildcard import never shadows it, on fields, arrays and returns alike.
    "league/Club.java": [
      "package league;",
      "import java.util.function.*;",
      "public class Club {",
      "  private Supplier source;",
      "  private Supplier[] sources;",
      "  Club(Supplier s, Supplier[] all) { this.source = s; this.sources = all; }",
      "  Supplier pick() { return source; }",
      "  void feed() { source.get(); }",
      "  void each() { for (Supplier s : sources) s.get(); }",
      "  void late() { var s = pick(); s.get(); }",
      "}",
    ].join("\n"),
    // Another package: the on-demand import brings the platform's in, so these calls run held functions.
    "cup/Match.java": [
      "package cup;",
      "import java.util.function.*;",
      "public class Match {",
      "  private Supplier<String> source;",
      "  private Supplier<String>[] sources;",
      "  Match(Supplier<String> s, Supplier<String>[] all) { this.source = s; this.sources = all; }",
      "  Supplier<String> pick() { return source; }",
      "  void feed() { source.get(); }",
      "  void each() { for (Supplier<String> s : sources) s.get(); }",
      "}",
    ].join("\n"),
  };
  it("keeps the same-package project class on a field, a loop over an array and a returned value (Java)", async () => {
    const l = links(await analyzeAll(java, "java")).map((x) => x.replace(/ \[.*\]$/, ""));
    expect(l.filter((x) => x.startsWith("Club.feed"))).toEqual(["Club.feed: source.get -> Supplier.java::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Club.each"))).toEqual(["Club.each: s.get -> Supplier.java::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Club.late") && x.includes("s.get"))).toEqual(["Club.late: s.get -> Supplier.java::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Match."))).toEqual([]);
  });
});

describe("a platform function-type name on a Kotlin field or list is judged by core too", () => {
  const kotlin = {
    "league/Supplier.kt": ["package league", "class Supplier {", "  fun get(): String = \"x\"", "}"].join("\n"),
    "league/Club.kt": [
      "package league",
      "import java.util.function.*",
      "class Club(private val source: Supplier, private val all: List<Supplier>) {",
      "  fun feed() { source.get() }",
      "  fun each() { for (s in all) s.get() }",
      "  fun every() { all.forEach { it.get() } }",
      "}",
    ].join("\n"),
    "cup/Match.kt": [
      "package cup",
      "import java.util.function.*",
      "class Match(private val source: Supplier<String>, private val all: List<Supplier<String>>) {",
      "  fun feed() { source.get() }",
      "  fun each() { for (s in all) s.get() }",
      "}",
    ].join("\n"),
  };
  it("keeps the same-package project class on a constructor field, a loop and a forEach (Kotlin)", async () => {
    const l = links(await analyzeAll(kotlin, "kotlin")).map((x) => x.replace(/ \[.*\]$/, ""));
    expect(l.filter((x) => x.startsWith("Club.feed"))).toEqual(["Club.feed: source.get -> Supplier.kt::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Club.each"))).toEqual(["Club.each: s.get -> Supplier.kt::Supplier.get"]);
    expect(l.filter((x) => x.startsWith("Match."))).toEqual([]);
  });
});


describe("a Kotlin constructor field and a builder's element type name the platform interface through core's rule", () => {
  const body = (pkg: string, imports: string[]) => [
    `package ${pkg}`,
    ...imports,
    "class Match(var onGoal: Consumer<String>) {",
    "  private val hooks = mutableMapOf<String, Consumer<String>>()",
    "  fun celebrate(who: String) {}",
    "  fun wire() { onGoal = ::celebrate; hooks[\"a\"] = ::celebrate }",
    "  fun goal() { onGoal.accept(\"x\") }",
    "  fun hook() { hooks[\"a\"]?.accept(\"x\") }",
    "}",
  ].join("\n");
  const project = { "league/Consumer.kt": ["package league", "class Consumer<T> { fun accept(who: T) {} }"].join("\n") };
  const flows = async (files: Record<string, string>) =>
    links(await analyzeAll(files, "kotlin"), "value-flow").filter((x) => x.startsWith("Match."));
  it("links through the platform interface, imported", async () => {
    expect(await flows({ "cup/Match.kt": body("cup", ["import java.util.function.Consumer"]) })).toEqual([
      "Match.goal: onGoal.accept -> Match.kt::Match.celebrate",
      "Match.hook: hooks[\"a\"]?.accept -> Match.kt::Match.celebrate",
    ]);
  });
  it("links nothing through a project class of that name in the file's own package", async () => {
    expect(await flows({ ...project, "league/Match.kt": body("league", ["import java.util.function.*"]) })).toEqual([]);
  });
  it("links nothing through a project class of that name imported by name", async () => {
    expect(await flows({ ...project, "cup/Match.kt": body("cup", ["import league.Consumer"]) })).toEqual([]);
  });
});

describe("a chained constructor hands its arguments on", () => {
  it("Java: this(…) reaches the field the other constructor stores it in", async () => {
    const files = {
      "league/Whistle.java": [
        "package league;",
        "public class Whistle {",
        "    private final Runnable blow;",
        "    public Whistle(Runnable blow) { this(blow, 1); }",
        "    public Whistle(Runnable blow, int times) { this.blow = blow; }",
        "    public void sound() { blow.run(); }",
        "}",
      ].join("\n"),
      "league/Referee.java": [
        "package league;",
        "public class Referee {",
        "    void kickoff() {}",
        "    void decoy() {}",
        "    void start() { Whistle w = new Whistle(this::kickoff); w.sound(); }",
        "}",
      ].join("\n"),
    };
    const out = links(await analyzeAll(files, "java"), "value-flow");
    expect(out).toContain("Whistle.sound: blow.run -> Referee.java::Referee.kickoff");
    expect(out.filter((l) => l.includes("decoy"))).toEqual([]);
  });

  it("Java: super(…) hands the argument to the base class's constructor, not the current one's", async () => {
    const files = {
      "league/Base.java": [
        "package league;",
        "public class Base {",
        "    protected final Runnable blow;",
        "    public Base(Runnable blow) { this.blow = blow; }",
        "    public void sound() { blow.run(); }",
        "}",
      ].join("\n"),
      "league/Horn.java": [
        "package league;",
        "public class Horn extends Base {",
        "    private Runnable spare;",
        "    public Horn(Runnable other) { super(other); }",
        "    public void spareSound() { spare.run(); }",
        "}",
      ].join("\n"),
      "league/Referee.java": [
        "package league;",
        "public class Referee {",
        "    void kickoff() {}",
        "    void start() { Horn h = new Horn(this::kickoff); h.spareSound(); h.sound(); }",
        "}",
      ].join("\n"),
    };
    const out = links(await analyzeAll(files, "java"), "value-flow");
    expect(out).toContain("Base.sound: blow.run -> Referee.java::Referee.kickoff");
    expect(out.filter((l) => l.startsWith("Horn."))).toEqual([]);
  });

  it("Java: an anonymous subclass's constructor arguments are the construction's", async () => {
    const files = {
      "league/Whistle.java": [
        "package league;",
        "public class Whistle {",
        "    private final Runnable blow;",
        "    public Whistle(Runnable blow) { this.blow = blow; }",
        "    public void sound() { blow.run(); }",
        "}",
      ].join("\n"),
      "league/Referee.java": [
        "package league;",
        "public class Referee {",
        "    void kickoff() {}",
        "    void start() { Whistle w = new Whistle(this::kickoff) { }; w.sound(); }",
        "}",
      ].join("\n"),
    };
    expect(links(await analyzeAll(files, "java"), "value-flow")).toContain("Whistle.sound: blow.run -> Referee.java::Referee.kickoff");
  });

  it("Java: a construction of a class imported from a library states no argument fact", async () => {
    const files = {
      "league/Referee.java": [
        "package league.pitch;",
        "import com.acme.Horn;",
        "public class Referee {",
        "    void kickoff() {}",
        "    void start() { Horn h = new Horn(this::kickoff); }",
        "}",
      ].join("\n"),
    };
    const [analysis] = await analyzeAll(files, "java");
    const facts = analysis!.classes.flatMap((c) => c.methods).flatMap((m) => m.valueFlow ?? []);
    expect(facts.filter((f) => f.kind === "arg")).toEqual([]);
  });

  it("Kotlin: a secondary constructor's : this(…) reaches the property the primary one stores it in", async () => {
    const files = {
      "league/Whistle.kt": [
        "package league",
        "class Whistle(private val blow: () -> Unit, times: Int) {",
        "    constructor(blow: () -> Unit) : this(blow, 1)",
        "    fun sound() { blow() }",
        "}",
      ].join("\n"),
      "league/Referee.kt": [
        "package league",
        "class Referee {",
        "    fun kickoff() {}",
        "    fun decoy() {}",
        "    fun start() { val w = Whistle(::kickoff); w.sound() }",
        "}",
      ].join("\n"),
    };
    const out = links(await analyzeAll(files, "kotlin"), "value-flow");
    expect(out).toContain("Whistle.sound: blow -> Referee.kt::Referee.kickoff");
    expect(out.filter((l) => l.includes("decoy"))).toEqual([]);
  });
});
