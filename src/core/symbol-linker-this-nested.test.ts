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

  it("pins knowingly: a one-line inner function (a minified file's members) keeps its this.lap() link", () => {
    const one = file([fn("outer", 1, 1), fn("lap", 1, 1), fn("track.run", 3, 3, [call("this.lap", 3)])]);
    expect(links(one)).toEqual(["track.run: this.lap -> lap:1"]);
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
