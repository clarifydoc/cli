import { describe, it, expect } from "vitest";
import type { Node } from "web-tree-sitter";
import "../registry.js"; // side effect: registers grammars and every plugin's call hooks
import { ensureLanguagesLoaded } from "../registry.js";
import { parseSource, type TreeSitterLanguage } from "../../parsers/parser-manager.js";
import { classifyCalls, extractCalls } from "./call-graph.js";
import { extractFunctions } from "../functions-classes/index.js";

/** Calls extracted from the first node of `type` — the way a plugin passes a function body. */
async function callsIn(src: string, language: TreeSitterLanguage, type: string, field = "body"): Promise<string[]> {
  await ensureLanguagesLoaded([language]);
  const tree = await parseSource(src, language, "f");
  const find = (n: Node): Node | null => {
    if (n.type === type) return n;
    for (const c of n.children) {
      const hit = find(c);
      if (hit) return hit;
    }
    return null;
  };
  const fn = find(tree.rootNode)!;
  return extractCalls(fn.childForFieldName(field), language).map((c) => c.name);
}

// An identifier passed as an argument is recorded as a call so that
// `items.map(formatPlayer)` links to formatPlayer. A name the function binds
// itself is a value, not a reference to a definition — recorded, the linker
// resolved it by name or through a factory alias to an unrelated function.
describe("extractCalls — callback-argument references", () => {
  it("TypeScript: keeps function references, drops parameters, locals, loop and arrow variables", async () => {
    expect(await callsIn(`
function setup(items, { player }, [first], ...rest) {
  const onClick = () => kickBall();
  const client = new ApiClient();
  let count; count = 1;
  button.on("click", onClick);
  save(items, player, first, rest, client, count);
  items.forEach(renderItem);
  register(helper);
  items.map(item => show(item));
  for (const it of items) consume(it);
  try { run() } catch (err) { report(err) }
}`, "typescript", "function_declaration")).toEqual([
      // forEach/map themselves are NOISE_CALLS; their callback arguments are not.
      "ApiClient", "button.on", "onClick", "save", "renderItem",
      "register", "helper", "show", "consume", "run", "report",
    ]);
  });

  it("TypeScript: a class method's parameters bind too", async () => {
    expect(await callsIn(`
class Svc {
  load(id: string, opts?: Options) { return this.repo.fetch(id, opts, mapRow); }
}`, "typescript", "method_definition")).toEqual(["this.repo.fetch", "mapRow"]);
  });

  it("Python: drops parameters, assignment and loop targets, with/except aliases", async () => {
    expect(await callsIn(`
def handler(self, request, player_id: int, *args, page=1, **kw):
    data = load(player_id)
    a, (b, c) = partition(data)
    for row in rows:
        emit(row)
    with open(path) as fh:
        read_config(fh)
    try:
        pass
    except Exception as err:
        log_error(err)
    total = 0
    total += 1
    executor.submit(process)
    register(self, request, args, page, kw, a, b, c, total, Depends)
`, "python", "function_definition")).toEqual([
      "load", "partition", "emit", "open", "path", "read_config", "log_error",
      "executor.submit", "process", "register", "Depends",
    ]);
  });

  it("Python: a lambda bound to a name is a function, so passing it stays a reference", async () => {
    expect(await callsIn(`
def wire(app):
    on_ready = lambda: start()
    app.subscribe(on_ready)
`, "python", "function_definition")).toEqual(["app.subscribe", "on_ready"]);
  });

  it("Java: an identifier argument is a value, never a callback reference (a method is passed as `this::m`)", async () => {
    expect(await callsIn(`
class A {
  void m(Car car, String... tags) {
    Driver driver = repo.load(car);
    for (Part part : car.parts()) audit(part);
    try { deliver(car, driver, tags); } catch (IOException e) { alert(e, fallback); }
  }
}`, "java", "method_declaration")).toEqual([
      "repo.load", "car.parts", "audit", "deliver", "alert",
    ]);
  });
});

describe("classifyCalls — the file's own code is not a DB call by name", () => {
  const classify = async (names: string[], language: TreeSitterLanguage, local: string[] = []) => {
    const { classifyCalls } = await import("./call-graph.js");
    const calls = names.map((name, i) => ({ name, kind: "internal" as const, target: null, line: i + 1 }));
    return classifyCalls(calls, [], language, undefined, new Set(local)).map((c) => `${c.name}:${c.kind}`);
  };

  it("keeps a call into a local definition internal, whatever its method is called", async () => {
    // `get` and `create` are in the DB method-name list; here they are the
    // file's own namespace object and function, which the linker must reach.
    expect(await classify(["requests.get", "create", "db.query"], "typescript", ["requests", "requests.get", "create"]))
      .toEqual(["requests.get:internal", "create:internal", "db.query:database"]);
  });

  it("does not read a method on this/self as database evidence by its name alone", async () => {
    expect(await classify(["this.exec", "self.repo.update", "clubs.get"], "python"))
      .toEqual(["this.exec:internal", "self.repo.update:internal", "clubs.get:internal"]);
  });

  it("reads a generic method name as database only on a data handle or a model", async () => {
    expect(await classify(["clubs.get", "scores.count", "clubRepo.get", "Club.objects.get", "Club.find", "session.query", "players.findMany"], "python"))
      .toEqual(["clubs.get:internal", "scores.count:internal", "clubRepo.get:database", "Club.objects.get:database", "Club.find:database", "session.query:database", "players.findMany:database"]);
  });
});

describe("classifyCalls — an explicit import beats an auto-imported global", () => {
  it("a Vue macro name the file imports from a module is that module's", async () => {
    const { classifyCalls } = await import("./call-graph.js");
    await ensureLanguagesLoaded(["typescript"]);
    const imp = [{ source: "./bus", specifiers: ["emit"], isDefault: false, isNamespace: false, isType: false, line: 1 }];
    const calls = (n: string) => ({ name: n, kind: "internal" as const, target: null, line: 1 });
    expect(classifyCalls([calls("emit")], imp, "typescript")[0]!.target).toBe("./bus");
    expect(classifyCalls([calls("emit")], [], "typescript")[0]!.target).toBe("vue");
  });
});

describe("extractCalls — classes built in place are no symbols", () => {
  it("TypeScript: a class expression's methods run on behalf of the function that builds it; a bound one stays a boundary", async () => {
    expect(await callsIn(`
function load(api) {
  const runner = new (class implements Runner { run() { return api.fetchPlayers(); } })();
  const Named = class { go() { return api.fetchClubs(); } };
  return runner;
}`, "typescript", "function_declaration")).toEqual(expect.arrayContaining(["api.fetchPlayers"]));
    expect(await callsIn(`
function load(api) {
  const Named = class { go() { return api.fetchClubs(); } };
}`, "typescript", "function_declaration")).not.toContain("api.fetchClubs");
  });
});

describe("classifyCalls — a parameter shadows a file-level factory alias", () => {
  it("leaves `club.transfer` on a parameter alone while another function's `const club = useClub()` stays an alias", () => {
    const aliases = new Map([["club", { source: "./useClub", factory: "useClub" }]]);
    const call = () => [{ name: "club.transfer", kind: "internal" as const, target: null, line: 3 }];
    const [own] = classifyCalls(call(), [], "typescript", aliases);
    expect([own!.kind, own!.target, own!.via]).toEqual(["cross-file", "./useClub", "useClub"]);
    const [param] = classifyCalls(call(), [], "typescript", aliases, undefined, new Set(["club"]));
    expect([param!.kind, param!.target, param!.via]).toEqual(["internal", null, undefined]);
  });
});

describe("classifyCalls — call kinds a receiver's name got wrong", () => {
  const classify = (names: string[], language: TreeSitterLanguage, origins?: Map<string, string>) =>
    classifyCalls(names.map((name, i) => ({ name, kind: "internal" as const, target: null, line: i + 1 })), [], language, undefined, undefined, undefined, undefined, origins)
      .map((c) => `${c.name}:${c.kind}`);

  it("does not read a worker pool's task methods as database calls", () => {
    expect(classify(["pool.submit", "pool.map", "pool.execute"], "python")).toEqual(["pool.submit:internal", "pool.map:internal", "pool.execute:database"]);
  });

  it("reads a database client's request() and the handle it hands out as database calls, not requests", () => {
    const origins = new Map([["request", "pool.request"], ["player", "db.player.findUnique"]]);
    expect(classify(["pool.request", "request.input", "request.query", "player.describe"], "javascript", origins))
      .toEqual(["pool.request:database", "request.input:database", "request.query:database", "player.describe:internal"]);
    // Without the binding, `request` is the HTTP library.
    expect(classify(["request.get"], "javascript")).toEqual(["request.get:api-call"]);
  });
});

/** Calls of the first function declaration in a TSX source, with how each name is used. */
async function usesIn(src: string): Promise<string[]> {
  await ensureLanguagesLoaded(["typescript"]);
  const tree = await parseSource(src, "typescript", "f.tsx");
  const find = (n: Node): Node | null => {
    if (n.type === "function_declaration") return n;
    for (const c of n.children) {
      const hit = find(c);
      if (hit) return hit;
    }
    return null;
  };
  return extractCalls(find(tree.rootNode)!.childForFieldName("body"), "typescript")
    .map((c) => (c.passed ? `${c.name}:${c.passed}` : c.name));
}

// A name handed on — an argument, a JSX attribute value — is marked `passed`, so the
// linker records it as `passes`, not as a call made at that line.
describe("extractCalls — names handed on", () => {
  it("marks a callback argument passed, and a JSX attribute naming a function", async () => {
    expect(await usesIn(`
function ClubPage({ onSave }) {
  register(onMatchLoaded);
  return <div>
    <button onClick={saveClub}>Save</button>
    <Toolbar onRefresh={clubs.loadLatest} renderItem={CarTile} onSave={onSave} label={"x"} />
  </div>;
}`)).toEqual(["register", "onMatchLoaded:argument", "saveClub:attribute", "Toolbar", "clubs.loadLatest:attribute", "CarTile:attribute"]);
  });

  it("keeps one call when the body also invokes the name it hands on", async () => {
    expect(await usesIn(`
function boot() {
  register(kickoff);
  kickoff();
}`)).toEqual(["register", "kickoff"]);
  });

  it("drops a handed-on member of a value the scope binds (`props.onSave`)", async () => {
    expect(await usesIn(`
function Garage(props) {
  return <button onClick={props.onSave}>Park</button>;
}`)).toEqual([]);
  });
});

/** Calls in the first node of `type`, with how each name is used. */
async function usesInLang(src: string, language: TreeSitterLanguage, type: string, field = "body"): Promise<string[]> {
  await ensureLanguagesLoaded([language]);
  const tree = await parseSource(src, language, "f");
  const find = (n: Node): Node | null => {
    if (n.type === type) return n;
    for (const c of n.children) {
      const hit = find(c);
      if (hit) return hit;
    }
    return null;
  };
  const at = find(tree.rootNode)!;
  return extractCalls(field ? at.childForFieldName(field) : at, language).map((c) => (c.passed ? `${c.name}:${c.passed}` : c.name));
}

describe("extractCalls — names handed on, per language", () => {
  it("TypeScript: a hook's returned functions, a handler destructured from a hook, the instance's own method", async () => {
    expect(await usesIn(`
function useClubActions() {
  const save = () => saveClub();
  const [rows, setRows] = useState([]);
  return { save, latest: loadLatest, rows };
}`)).toEqual(["useState", "save:return", "loadLatest:return", "rows:return"]);
    expect(await usesIn(`
function HookPage({ label }) {
  const { save } = useClubActions();
  const [matches, refresh] = useMatches();
  window.addEventListener("resize", this.onResize);
  return <button onClick={save} title={label}>{refresh.length}</button>;
}`)).toEqual(["useClubActions", "useMatches", "window.addEventListener", "this.onResize:argument", "save:attribute"]);
  });

  it("Python: a keyword callback and the instance's own method; a parameter stays a value", async () => {
    expect(await usesInLang(`
def start(self, timeout):
    Thread(target=kick_off, name=timeout)
    register(self.handle, cb=self.tick)
`, "python", "function_definition")).toEqual(["Thread", "kick_off:argument", "register", "self.handle:argument", "self.tick:argument"]);
  });

  it("Kotlin: callable references, never a class literal", async () => {
    expect(await usesInLang(`
fun wire() {
  register(::save)
  bus.on(Club::promote, Club::class)
}`, "kotlin", "function_body", "")).toEqual(["register", "save:argument", "bus.on", "Club.promote:argument"]);
  });

  it("C#: method groups, never a camelCase value", async () => {
    expect(await usesInLang(`
class Wiring { void Wire(int count) { Register(Save); Bus.On(this.Promote); Run(count, total); } }
`, "csharp", "method_declaration")).toEqual(["Register", "Save:argument", "Bus.On", "this.Promote:argument", "Run"]);
  });

  // The binding tables are each language's own. Read as a union over the loaded plugins, a file's
  // calls depended on which other languages its worker thread had met before it.
  it("C#: a PascalCase name the member declares or assigns is a value", async () => {
    expect(await usesInLang(`
class Wiring { void Wire() { const int MaxClubs = 20; Stadium = Find(); Register(MaxClubs, Stadium, Save); } }
`, "csharp", "method_declaration")).toEqual(["Find", "Register", "Save:argument"]);
  });

  it("Java: assigning a field does not bind the method of its name, whatever else is loaded", async () => {
    await ensureLanguagesLoaded(["typescript"]);
    await ensureLanguagesLoaded(["java"]);
    const tree = await parseSource(`
class Squad { Player captain; void pick() { captain = captain(7); } }`, "java", "f");
    const find = (n: Node): Node | null => (n.type === "method_declaration" ? n : n.children.map(find).find(Boolean) ?? null);
    const calls = extractCalls(find(tree.rootNode)!.childForFieldName("body"), "java");
    expect(calls.map((c) => [c.name, c.boundLocally ?? false])).toEqual([["captain", false]]);
  });
});

describe("classifyCalls — a tRPC client call is a request, not a query", () => {
  const kinds = (names: string[], source = "./server") =>
    classifyCalls(names.map((name) => ({ name, line: 1, kind: "internal" }) as never), [{ source, specifiers: ["AppRouter"], line: 1 }] as never, "typescript").map((c) => `${c.name}:${c.kind}`);
  it("reads `trpc.club.byId.query` and `.mutate` as api-calls", () => {
    expect(kinds(["trpc.club.byId.query", "trpc.club.rename.mutate"])).toEqual(["trpc.club.byId.query:api-call", "trpc.club.rename.mutate:api-call"]);
  });
  it("needs trpc named by the root or an import, and leaves a database client and `this` alone", () => {
    expect(kinds(["client.club.byId.query"])).toEqual(["client.club.byId.query:database"]);
    expect(kinds(["client.club.byId.query"], "@trpc/client")).toEqual(["client.club.byId.query:api-call"]);
    expect(kinds(["db.club.byId.query", "this.trpc.club.byId.query"])).toEqual(["db.club.byId.query:database", "this.trpc.club.byId.query:internal"]);
  });
});

// A member chain broken across lines (the way Prettier and most formatters write a long chain) is named as on one
// line, so it links like its one-line twin (real-repo FP).
describe("extractCalls — member chains written across lines", () => {
  it("names a chain broken before or after the dot as on one line, in TypeScript, Python, Java and C#", async () => {
    expect(await callsIn(`function f() {\n  club\n    .save()\n    .then(() => {});\n  this.garage\n    ?.park();\n}`, "typescript", "function_declaration"))
      .toEqual(expect.arrayContaining(["club.save", "this.garage?.park"]));
    expect(await callsIn(`def f():\n    return (club\n        .save())\n`, "python", "function_definition")).toContain("club.save");
    expect(await callsIn(`class A { void f() { repo\n      .save(club); } }`, "java", "method_declaration")).toContain("repo.save");
    expect(await callsIn(`class A { void F() { _repo\n      .Save(club); } }`, "csharp", "method_declaration")).toContain("_repo.Save");
  });

  it("names a chain with comments between its links, or inside its arguments, as without them", async () => {
    const calls = await callsIn(`function f() {
  club
    // isn't (the first
    .locate("https://league.example/#a", /* the id */ 4) // a team.of(
    /* by
       name */
    .save();
}`, "typescript", "function_declaration");
    expect(calls).toEqual(expect.arrayContaining(["club.locate", `club.locate("https://league.example/#a", 4).save`]));
    expect(await callsIn(`def f():\n    return (\n        club  # isn't (\n        .locate("#1")\n        # then\n        .save()\n    )\n`, "python", "function_definition"))
      .toEqual(expect.arrayContaining(["club.locate", `club.locate("#1").save`]));
    expect(await callsIn(`class A { void f() { new /* a */ Club(); } }`, "java", "method_declaration")).toContain("new Club");
    // A C# directive line between two links adds no code either.
    expect(await callsIn(`class A { void F() {\n  club.Rule(1)\n#pragma warning disable CS0612\n    .Kit(2)\n#region goals\n    .Goal();\n#endregion\n} }`, "csharp", "method_declaration"))
      .toEqual(expect.arrayContaining(["club.Rule(1).Kit", "club.Rule(1).Kit(2).Goal"]));
  });

  it("keeps a name with no broken chain, and whitespace on one line, as written", async () => {
    const { compactCallName } = await import("./call-graph.js");
    expect(compactCallName("club.save")).toBe("club.save");
    expect(compactCallName("league.clubs[ 1 ].save")).toBe("league.clubs[ 1 ].save");
    expect(compactCallName("club.\n    save")).toBe("club.save");
    expect(compactCallName("club \\\n    .save")).toBe("club.save");
    expect(compactCallName("Garage::\n  open")).toBe("Garage::open");
    expect(compactCallName("garage\n  ->open")).toBe("garage->open");
    expect(compactCallName(null)).toBe(null);
  });
});

/** A bundle's wrapper holds thousands of functions, and each one's calls ask what the wrapper binds. */
describe("the names of an enclosing scope are read once", () => {
  it("a wrapper holding thousands of functions and locals is read in seconds, each call answered as before", async () => {
    await ensureLanguagesLoaded(["javascript"]);
    const count = 4_000;
    const body = Array.from({ length: count }, (_, i) => `var gear${i} = make(${i});\nfunction drive${i}() { gear${i}(); drive${(i + 1) % count}(); held(); }`).join("\n");
    const source = `var garage = function () {\nvar held = function () { return 1; };\n${body}\n};`;
    const tree = await parseSource(source, "javascript", "garage.js");
    const started = Date.now();
    const functions = extractFunctions(tree, source, "javascript");
    expect(Date.now() - started).toBeLessThan(6_000);
    const calls = functions.find((f) => f.name === "drive7")!.calls;
    expect(calls.map((c) => [c.name, c.boundLocally ?? false])).toEqual([["gear7", true], ["drive8", false], ["held", false]]);
  }, 120_000);
});
