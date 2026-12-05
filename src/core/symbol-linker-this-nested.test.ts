import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, ClassInfo, FileAnalysis, FunctionInfo } from "../types/analysis.js";

/**
 * `this.init()` names a member of the object; a function declared inside another function is a local name, never
 * a member. Hand-built analyses, as the JavaScript plugin emits them (object-literal methods are `Club.init`).
 */

const call = (name: string, line: number): CallInfo => ({ name, kind: "internal", target: null, line });

const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: false, decorators: [] });

/** The span's columns on its first and last line, as the JavaScript plugin states them where callables share a line. */
const cols = (f: FunctionInfo, column: number, endColumn: number): FunctionInfo => ({ ...f, column, endColumn });

const file = (functions: FunctionInfo[]): FileAnalysis =>
  ({ filePath: "match.js", projectId: "root", language: "javascript", functions, classes: [], imports: [], exports: [], routes: [], dataSources: [] } as unknown as FileAnalysis);

const cls = (name: string, line: number, endLine: number, extendsName: string | null = null): ClassInfo =>
  ({ name, kind: "class", extends: extendsName, implements: [], methods: [], properties: [], decorators: [], isExported: false, line, endLine });

const links = (a: FileAnalysis) =>
  buildSymbolLinks([a]).filter((l) => l.relation !== "reference").map((l) => `${l.sourceSymbol}: ${l.callName} -> ${l.targetSymbol}:${l.targetLine}`);

describe("a this-call and a function nested in another function", () => {
  const nested = (extra: FunctionInfo[] = []) => file([
    fn("setupMatch", 1, 4, [call("init", 3)]),
    fn("init", 2, 2),
    fn("Club.kickoff", 6, 6, [call("this.init", 6)]),
    ...extra,
  ]);

  it("does not link this.init() to the nested function", () => {
    expect(links(nested()).filter((l) => l.startsWith("Club.kickoff"))).toEqual([]);
  });

  it("never lands on the nested function when the object has its own init", () => {
    const found = links(nested([fn("Club.init", 6, 6)]));
    expect(found.filter((l) => l.startsWith("Club.kickoff") && l.endsWith("init:2"))).toEqual([]);
  });

  it("keeps the bare init() link to the nested function", () => {
    expect(links(nested()).filter((l) => l.startsWith("setupMatch"))).toEqual(["setupMatch: init -> init:2"]);
  });

  it("still links this.init() to a top-level function of the file", () => {
    const top = file([fn("init", 1, 1), fn("Club.kickoff", 3, 3, [call("this.init", 3)])]);
    expect(links(top)).toEqual(["Club.kickoff: this.init -> init:1"]);
  });

  it("order of declaration does not matter: the top-level init stays linked after a nested namesake", () => {
    const top = fn("init", 1, 1);
    const setup = fn("setup", 2, 4, [call("init", 3)]);
    const innerInit = fn("init", 3, 3);
    const kick = fn("club.kick", 6, 6, [call("this.init", 6)]);
    for (const order of [[top, setup, innerInit, kick], [setup, innerInit, top, kick]]) {
      const found = links(file(order.map((f) => ({ ...f })))).filter((l) => l.startsWith("club.kick"));
      expect(found).toEqual(["club.kick: this.init -> init:1"]);
    }
  });

  it("does not link this.lap() to a function its holder declares on the same line", () => {
    // `function outer(){ function lap(){} }` on one line: the columns say outer holds lap.
    const one = file([cols(fn("outer", 1, 1), 0, 40), cols(fn("lap", 1, 1), 18, 34), fn("track.run", 3, 3, [call("this.lap", 3)])]);
    expect(links(one)).toEqual([]);
  });

  it("links this.lap() to a sibling function on the same line (a minified file)", () => {
    // `function outer(a){…}function lap(b){…}`: outer ends where lap starts; neither holds the other.
    const one = file([cols(fn("outer", 1, 1), 0, 30), cols(fn("lap", 1, 1), 30, 60), cols(fn("track.run", 1, 1, [call("this.lap", 1)]), 70, 110)]);
    expect(links(one)).toEqual(["track.run: this.lap -> lap:1"]);
  });

  it("links a one-line function that ends where a longer sibling starts on its line", () => {
    // `function warmUp(){…}function lap(){` and lap runs on: by lines alone lap holds warmUp.
    const one = file([cols(fn("warmUp", 1, 1), 0, 30), cols(fn("lap", 1, 4), 30, 1), fn("track.run", 6, 6, [call("this.warmUp", 6)])]);
    expect(links(one)).toEqual(["track.run: this.warmUp -> warmUp:1"]);
  });

  it("reads a one-line pair without columns as nesting, as its lines say", () => {
    const one = file([fn("outer", 1, 1), fn("lap", 1, 1), fn("track.run", 3, 3, [call("this.lap", 3)])]);
    expect(links(one)).toEqual([]);
  });

  it("a nested namesake of a different function does not hide an unrelated top-level one", () => {
    const a = file([
      fn("setup", 1, 3), fn("init", 2, 2), fn("teardown", 4, 6), fn("init", 5, 5),
      fn("club.kick", 8, 8, [call("this.init", 8)]),
    ]);
    expect(links(a)).toEqual([]);
  });

  it("does not link self.lap() of a free function through a class's base to the nested function", () => {
    const a = file([
      fn("squadIndexOf", 1, 4), fn("lap", 2, 2),
      fn("tick", 6, 8, [call("self.lap", 7)]),
    ]);
    a.classes = [cls("Club", 10, 11), cls("YouthClub", 12, 13, "Club")];
    expect(links(a).filter((l) => l.startsWith("tick"))).toEqual([]);
  });
});

describe("a this-call between the methods of an object a function returns", () => {
  // `export default (id) => ({ setLineup(x) { … }, kickoff() { this.setLineup(…) } })`: the methods nest in the
  // factory by their spans, but the factory returns them as the object's members, which is what `this` is.
  const factory = (members: FunctionInfo["returnedMembers"]) => {
    const outer = fn("default", 1, 9);
    outer.returnedMembers = members;
    return file([outer, fn("setLineup", 2, 4), fn("kickoff", 5, 8, [call("this.setLineup", 6)])]);
  };

  it("links this.setLineup() to the sibling method the factory returns inline", () => {
    const found = links(factory([{ key: "setLineup", kind: "inline" }, { key: "kickoff", kind: "inline" }]));
    expect(found).toContain("kickoff: this.setLineup -> setLineup:2");
  });

  it("links it when the factory returns the local function under its own name", () => {
    const found = links(factory([{ key: "setLineup", local: "setLineup", kind: "function" }]));
    expect(found).toContain("kickoff: this.setLineup -> setLineup:2");
  });

  it("does not link a nested function the factory does not return", () => {
    const found = links(factory([{ key: "kickoff", kind: "inline" }]));
    expect(found.filter((l) => l.startsWith("kickoff"))).toEqual([]);
  });
});

describe("a this-call of a local function its holder stores on the receiver", () => {
  // `local resume = function(ok) … end` … `self.resume = resume` in one method, `self.resume(true)` in another:
  // the holder's value-flow copy of the local into the member makes the local function the object's member.
  const stored = (receiver: "this" | "self", facts: FunctionInfo["valueFlow"]) => {
    const open = fn("Garage.open", 1, 6);
    open.valueFlow = facts;
    return file([open, fn("resume", 2, 2), fn("honk", 3, 3), fn("Garage.arrive", 8, 8, [call(`${receiver}.resume`, 8), call(`${receiver}.honk`, 8)])]);
  };
  const copy = (receiver: string, from: string, member: string): NonNullable<FunctionInfo["valueFlow"]>[number] =>
    ({ kind: "copy", from: { name: from }, to: { name: receiver, member }, line: 4 });

  it("links this.resume() to the local function the holder stores under that name", () => {
    expect(links(stored("this", [copy("this", "resume", "resume")]))).toEqual(["Garage.arrive: this.resume -> resume:2"]);
  });

  it("links self.resume() the same way", () => {
    expect(links(stored("self", [copy("self", "resume", "resume")]))).toEqual(["Garage.arrive: self.resume -> resume:2"]);
  });

  it("does not link a member the holder fills with something else", () => {
    const facts: FunctionInfo["valueFlow"] = [{ kind: "result", call: "makeHorn", line: 5, to: { name: "this", member: "honk" } }];
    expect(links(stored("this", facts))).toEqual([]);
  });

  it("does not link the local stored under another name, nor another local stored under its name", () => {
    expect(links(stored("this", [copy("this", "resume", "restart"), copy("this", "honk", "resume")]))).toEqual([]);
  });

  it("does not link a store on another object", () => {
    expect(links(stored("this", [copy("garage", "resume", "resume")]))).toEqual([]);
  });
});

describe("a this-call to a function the holder returns beside a spread", () => {
  // `setup() { const whistle = () => {…}; return { ...useLeague(), whistle } }` with `start() { this.whistle() }`: the
  // literal is open, but it still lists `whistle`, which the holder hands back as a member. A name only the spread
  // could supply, or one the literal does not list, stays a local of the holder.
  const holder = (listed: FunctionInfo["returnedListed"], members?: FunctionInfo["returnedMembers"]) => {
    const setup = fn("setup", 1, 9);
    if (listed) setup.returnedListed = listed;
    if (members) setup.returnedMembers = members;
    return file([setup, fn("whistle", 2, 2), fn("hidden", 3, 3), fn("start", 11, 14, [call("this.whistle", 12), call("this.hidden", 13)])]);
  };

  it("links this.whistle() to the function the open literal lists, and not the one it leaves out", () => {
    const found = links(holder([{ key: "whistle", local: "whistle", kind: "function" }]));
    expect(found).toContain("start: this.whistle -> whistle:2");
    expect(found.filter((l) => l.includes("hidden"))).toEqual([]);
  });

  it("links nothing when the holder states no listed member", () => {
    expect(links(holder(undefined))).toEqual([]);
  });
});
