import { describe, it, expect } from "vitest";
import "../extractors/registry.js";
import { ensureLanguagesLoaded } from "../extractors/registry.js";
import { parseSource, type TreeSitterLanguage } from "../parsers/parser-manager.js";
import { extractClasses, extractFunctions } from "../extractors/functions-classes/index.js";
import { createEmptyAnalysis, type FileAnalysis, type Language } from "../types/analysis.js";
import { restoreTypedReceiverCalls } from "./typed-receivers.js";
import { extractWithRegex } from "./regex-extractor.js";

/** Extract functions/classes the way the per-file pipeline does, then restore. */
async function analyze(src: string, language: TreeSitterLanguage, path: string): Promise<FileAnalysis> {
  await ensureLanguagesLoaded([language]);
  const tree = await parseSource(src, language, path);
  const a = createEmptyAnalysis(path, language as Language);
  a.functions = extractFunctions(tree, src, language);
  a.classes = extractClasses(tree, src, language);
  restoreTypedReceiverCalls(a);
  return a;
}

const callsOf = (a: FileAnalysis, cls: string, method: string): string[] =>
  a.classes.find((c) => c.name === cls)!.methods.find((m) => m.name === method)!.calls.map((c) => c.name);

describe("restoreTypedReceiverCalls — noise-named methods on declared receivers", () => {
  it("PHP: keeps `find`/`send` on typed fields and params, drops them on untyped receivers", async () => {
    const a = await analyze(`<?php
class Svc {
  private PlayerRepository $repo;
  private $items;
  public function __construct(private Notifier $notifier) {}
  public function run(Parser $parser) {
    $u = $this->repo->find(1);
    $this->notifier->send("hi");
    $parser->parse("x");
    $this->items->map(fn($i) => $i);
    return $u;
  }
}`, "php", "Svc.php");
    expect(callsOf(a, "Svc", "run")).toEqual(["this.repo.find", "this.notifier.send", "parser.parse"]);
  });

  it("Python: a local typed only by its initializer call keeps a noise-named call", async () => {
    const a = await analyze(`
def run(text):
    parser = get_parser()
    parser.parse(text)
    other.find("x")
`, "python", "svc.py");
    const calls = a.functions.find((f) => f.name === "run")!.calls.map((c) => c.name);
    expect(calls).toContain("parser.parse");
    expect(calls).not.toContain("other.find");
  });

  it("TypeScript: Array#find on an array-typed field stays noise; a repository's find does not", async () => {
    const a = await analyze(`
class Svc {
  private items: Item[] = [];
  constructor(private readonly repo: PlayerRepository) {}
  run() {
    this.items.find((i) => i.ok);
    return this.repo.find(1);
  }
}`, "typescript", "svc.ts");
    expect(callsOf(a, "Svc", "run")).toEqual(["this.repo.find"]);
  });

  it("restores at the position the walk found the call", async () => {
    const a = await analyze(`<?php
class Svc {
  private PlayerRepository $repo;
  public function run() { $this->a(); $this->repo->find(1); $this->b(); }
}`, "php", "Svc.php");
    expect(callsOf(a, "Svc", "run")).toEqual(["this.a", "this.repo.find", "this.b"]);
  });

  it("regex path: a declared field's `delete` comes back, a bare `delete(x)` waits for the project pass", async () => {
    await ensureLanguagesLoaded(["dart"]);
    const a = extractWithRegex(`
class Svc {
  final PgRepo _repo;
  Svc(this._repo);
  void run() {
    _repo.delete(1);
    delete(2);
  }
}`, "lib/svc.dart", "dart");
    restoreTypedReceiverCalls(a);
    expect(callsOf(a, "Svc", "run")).toContain("_repo.delete");
    // Held for `dropUnseenNoiseCalls`: kept only where the project declares a function `delete`.
    const run = a.classes.find((c) => c.name === "Svc")!.methods.find((m) => m.name === "run")!;
    expect(run.calls.find((c) => c.name === "delete")?.noiseNamed).toBe(true);
  });

  it("Java: a static call on a class comes back whatever its leaf; a constant's or a builtin's does not", async () => {
    const a = await analyze(`
class Coach {
  void run() {
    ClubStore.find(1L);
    ClubStore.log("kickoff");
    LOG.info("x");
    String.join(",", "a", "b");
  }
}`, "java", "Coach.java");
    expect(callsOf(a, "Coach", "run")).toEqual(["ClubStore.find", "ClubStore.log"]);
  });

  it("TypeScript: only a class the module imports or declares counts", async () => {
    await ensureLanguagesLoaded(["typescript"]);
    const src = `
export function run(x: object) {
  ClubStore.find(1);
  Object.keys(x);
}`;
    const tree = await parseSource(src, "typescript", "coach.ts");
    const a = createEmptyAnalysis("coach.ts", "typescript");
    a.functions = extractFunctions(tree, src, "typescript");
    a.imports = [{ source: "./store", specifiers: ["ClubStore"], isDefault: false, isNamespace: false, isType: false, line: 1 }];
    restoreTypedReceiverCalls(a);
    expect(a.functions.find((f) => f.name === "run")!.calls.map((c) => c.name)).toEqual(["ClubStore.find"]);
  });
});

describe("restoreTypedReceiverCalls — the enclosing class's own noise-named methods", () => {
  it("Java: a bare `send(…)` and `this.send(…)` call the class's own (or same-file base's) method", async () => {
    const a = await analyze(`
abstract class Notifier {
  protected abstract void send(String c);
}
class MailNotifier extends Notifier {
  void notifyClub(String c) { send(c); this.send(c); log(c); }
  protected void send(String c) {}
}`, "java", "MailNotifier.java");
    expect(callsOf(a, "MailNotifier", "notifyClub")).toEqual(["send", "this.send"]);
  });

  it("TypeScript: only `this.send` — a bare `send` there is no member", async () => {
    const a = await analyze(`
class Notifier {
  notifyClub(c: string) { send(c); this.send(c); }
  send(c: string) {}
}`, "typescript", "notifier.ts");
    expect(callsOf(a, "Notifier", "notifyClub")).toEqual(["this.send"]);
  });
});

describe("restoreTypedReceiverCalls — a named import keeps a noise-named bare call", () => {
  const src = `
export function kick(club: string, send: (s: string) => void, list: string[]) {
  send(club);
  list.find((x) => x);
}
export function lineup(club: string) {
  send(club);
  find(1);
  ns.send(club);
  other.find(2);
}`;
  it("keeps send/find imported by name; not a namespace member, a parameter or an unimported name", async () => {
    await ensureLanguagesLoaded(["typescript"]);
    const tree = await parseSource(src, "typescript", "page.ts");
    const a = createEmptyAnalysis("page.ts", "typescript" as Language);
    a.functions = extractFunctions(tree, src, "typescript");
    a.imports = [
      { source: "./match", specifiers: ["send", "findMatch"], isDefault: false, isNamespace: false, isType: false, line: 1, aliases: { findMatch: "find" } },
      { source: "./rules", specifiers: ["find"], isDefault: false, isNamespace: false, isType: false, line: 2 },
      { source: "./ns", specifiers: ["ns"], isDefault: false, isNamespace: true, isType: false, line: 3 },
    ];
    restoreTypedReceiverCalls(a);
    const calls = (n: string) => a.functions.find((f) => f.name === n)!.calls.map((c) => c.name);
    expect(calls("lineup")).toEqual(["send", "find"]);
    expect(calls("kick")).toEqual([]);
  });
});
