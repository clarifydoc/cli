import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/**
 * A function value handed to one overload of a callee reaches that overload's parameter only, never a sibling's:
 * overloads of one name in one class share a symbol, and the solver keeps each one's formals apart.
 */
describe("value-flow: overloads of a callee keep their own formals", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-overloads-"));
    const root = join(dir, "league");
    await mkdir(root, { recursive: true });
    await writeFile(join(root, "announcer.cpp"), [
      "struct Announcer {",
      "  void announce(void (*cb)()) { cb(); }",
      "  void announce(void (*cb)(), int minute) { cb(); }",
      "  void substitute(void (*cb)(), int shirt) { cb(); }",
      "  void substitute(int shirt, void (*cb)()) { cb(); }",
      "};",
      "void kickoff() {}",
      "void whistle() {}",
      "void run(Announcer& a) {",
      "  a.announce(kickoff);",
      "  a.announce(whistle, 90);",
      "  a.substitute(kickoff, 7);",
      "  a.substitute(7, whistle);",
      "}",
      "",
    ].join("\n"));
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("binds each function to its own overload", async () => {
    const summary = await loadReportSummary(join(dir, "out"));
    const flows = (summary.symbolLinks ?? [])
      .filter((l) => l.strategy === "value-flow")
      .map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}`)
      .sort();
    expect(flows).toEqual([
      "Announcer.announce(void(*cb)(),int)@3 -> whistle",
      "Announcer.announce(void(*cb)())@2 -> kickoff",
      "Announcer.substitute(int,void(*cb)())@5 -> whistle",
      "Announcer.substitute(void(*cb)(),int)@4 -> kickoff",
    ].sort());
  });
});

/** The value-flow links of a project of the given files, as `source@line -> target`. */
async function flowsOf(files: Readonly<Record<string, string>>): Promise<{ flows: string[]; calls: string[] }> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-closures-"));
  try {
    const root = join(dir, "league");
    await mkdir(root, { recursive: true });
    for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text);
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    const links = (await loadReportSummary(join(dir, "out"))).symbolLinks ?? [];
    return {
      flows: links.filter((l) => l.strategy === "value-flow").map((l) => `${l.sourceLine} ${l.callName} -> ${l.targetSymbol}`).sort(),
      calls: links.filter((l) => /\bwash$/.test(l.callName)).map((l) => `${l.sourceSymbol.replace(/\(.*$/, "")}@${l.sourceLine} -> ${l.targetLine}${l.overloadsFit ? ` (${l.overloadsFit} fit)` : ""}`).sort(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("value-flow: a closure reaches only the overloads whose function type takes it", () => {
  it("a protocol's requirement and its extension's generic overloads keep their callers' completions apart (real-repo FP)", async () => {
    const { flows, calls } = await flowsOf({
      "Bay.swift": [
        "import Foundation",
        "",
        "public protocol Bay {",
        "    func wash(_ block: @escaping (Car) -> Void, completion: (() -> Void)?, on queue: DispatchQueue)",
        "}",
        "",
        "public extension Bay {",
        "    func wash<T>(_ block: @escaping (Car) -> T, completion: ((T) -> Void)?, on queue: DispatchQueue) {",
        "        wash(block, completion: { (result: Result<T, Error>) in",
        "            completion?(try! result.get())",
        "        }, on: queue)",
        "    }",
        "    func wash<T>(_ block: @escaping (Car) throws -> T, completion: ((Result<T, Error>) -> Void)?, on queue: DispatchQueue) {",
        "        var result: Result<T, Error>?",
        "        wash({ car in result = Result(catching: { try block(car) }) }, completion: {",
        "            guard let result else { return }",
        "            completion?(result)",
        "        }, on: queue)",
        "    }",
        "}",
        "public class Car {}",
        "",
      ].join("\n"),
      "Garage.swift": [
        "import Foundation",
        "",
        "public class Garage {",
        "    let bay: Bay",
        "    init(bay: Bay) { self.bay = bay }",
        "    func close() {",
        "        bay.wash({ car in self.scrub(car) }, completion: { self.sweep() }, on: .main)",
        "    }",
        "    func leave(done: @escaping () -> Void) {",
        "        bay.wash({ car in self.scrub(car) }, completion: done, on: .main)",
        "    }",
        "    func lock() { leave(done: { self.bolt() }) }",
        "    func size() {",
        "        bay.wash({ car in self.measure(car) }, completion: { size in self.note(size) }, on: .main)",
        "    }",
        "    func check() {",
        "        bay.wash({ car in try self.inspect(car) }, completion: { result in self.report(result) }, on: .main)",
        "    }",
        "    func scrub(_ car: Car) {}",
        "    func sweep() {}",
        "    func bolt() {}",
        "    func measure(_ car: Car) -> Int { return 1 }",
        "    func note(_ size: Int) {}",
        "    func inspect(_ car: Car) throws -> Int { return 1 }",
        "    func report(_ result: Result<Int, Error>) {}",
        "}",
        "",
      ].join("\n"),
    });
    // `{ }` could fill `(T) -> Void` with a `T` of `Void`: the requirement writes the type out, so the call is its.
    expect(calls).toContain("Garage.close@7 -> 4");
    expect(calls).toContain("Garage.leave@10 -> 4");
    // The generic overload hands its completion on inside a closure given to the throwing one, which so runs both.
    expect(flows).toEqual([
      "10 completion -> Garage.note",
      "15 block -> Garage.inspect",
      "15 block -> Garage.measure",
      "17 completion -> Garage.note",
      "17 completion -> Garage.report",
    ]);
  });

  it("an argument that leaves two of three overloads reaches those two", async () => {
    const { flows } = await flowsOf({
      "Booth.java": [
        "class Goal {}",
        "class Card {}",
        "class Booth {",
        "  void call(Goal goal, Runnable then) { then.run(); }",
        "  void call(Card card, Runnable then) { then.run(); }",
        "  void call(int minute, Runnable then) { then.run(); }",
        "}",
        "class Commentator {",
        "  void open(Booth booth) { booth.call(null, this::cheer); }",
        "  void close(Booth booth) { booth.call(90, this::rest); }",
        "  void cheer() {}",
        "  void rest() {}",
        "}",
        "",
      ].join("\n"),
    });
    expect(flows).toEqual(["4 then.run -> Commentator.cheer", "5 then.run -> Commentator.cheer", "6 then.run -> Commentator.rest"]);
  });
});
