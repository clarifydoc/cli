import { describe, it, expect } from "vitest";
import { declarationCandidates } from "./symbol-linker.js";
import { classesOpenAt } from "./class-nesting.js";
import type { ClassInfo } from "../types/analysis.js";

const cls = (name: string, line: number, endLine: number, o: Partial<ClassInfo> = {}): ClassInfo =>
  ({ name, kind: "class", extends: null, implements: [], methods: [], properties: [], decorators: [], isExported: true, line, endLine, ...o });

/** The `classAt` map's `get`, keyed `file\0name` as the linker keys it. */
const catalog = (entries: Array<[string, ClassInfo]>) => {
  const m = new Map(entries.map(([file, c]) => [`${file}\0${c.name}`, c]));
  return { get: (key: string) => m.get(key) };
};

describe("declarationCandidates: the files a type's name means", () => {
  const classAt = catalog([
    ["club.h", cls("Club", 1, 9)],
    ["club.cc", cls("Club", 1, 5, { extension: true })],
    ["match.h", cls("Club", 1, 9)],
  ]);
  const files = ["club.cc", "club.h", "match.h", "kickoff.h"];

  it("`declared` keeps the declaring files, a file without the class counting as declaring", () => {
    expect(declarationCandidates(classAt, "Club", files, "declared")).toEqual(["club.h", "match.h", "kickoff.h"]);
  });

  it("`parts-last` puts the extending parts after the declarations, in order", () => {
    expect(declarationCandidates(classAt, "Club", files, "parts-last")).toEqual(["club.h", "match.h", "kickoff.h", "club.cc"]);
  });

  it("`all` falls back to every file when only parts are left; `declared` then answers none", () => {
    expect(declarationCandidates(classAt, "Club", ["club.cc"], "all")).toEqual(["club.cc"]);
    expect(declarationCandidates(classAt, "Club", ["club.cc"], "declared")).toEqual([]);
  });

  it("answers the files as given where no part exists", () => {
    const list = ["club.h", "match.h"];
    for (const keep of ["declared", "all", "parts-last"] as const) expect(declarationCandidates(classAt, "Club", list, keep)).toEqual(list);
  });
});

describe("declarationCandidates: a Go stub (`memberSpanOnly`) holding methods of a type another file declares", () => {
  const classAt = catalog([
    ["pkg/a_methods.go", cls("Club", 3, 4, { memberSpanOnly: true })],
    ["pkg/club.go", cls("Club", 1, 8)],
  ]);
  const files = ["pkg/a_methods.go", "pkg/club.go"];

  it("is a part wherever the declaring files are asked for", () => {
    expect(declarationCandidates(classAt, "Club", files, "declared")).toEqual(["pkg/club.go"]);
    expect(declarationCandidates(classAt, "Club", files, "parts-last")).toEqual(["pkg/club.go", "pkg/a_methods.go"]);
  });

  it("stays a candidate where every file is the fallback, as the only file or beside the declaration", () => {
    expect(declarationCandidates(classAt, "Club", files, "all")).toEqual(files);
    expect(declarationCandidates(classAt, "Club", ["pkg/a_methods.go"], "all")).toEqual(["pkg/a_methods.go"]);
  });
});

describe("classesOpenAt: the class enclosing a line", () => {
  const outer = cls("Garage", 1, 40);
  const inner = cls("Car", 10, 20);
  const stub = cls("Player", 5, 30, { memberSpanOnly: true });
  const generated = cls("Referee", 12, 14, { synthetic: true });

  it("lists the classes whose body holds the line, innermost first", () => {
    expect(classesOpenAt([outer, inner], 15).map((c) => c.name)).toEqual(["Car", "Garage"]);
    expect(classesOpenAt([outer, inner], 25).map((c) => c.name)).toEqual(["Garage"]);
    expect(classesOpenAt([outer, inner], 50)).toEqual([]);
  });

  it("leaves out a stand-in class whose extent only spans its members (a Go stub)", () => {
    expect(classesOpenAt([outer, stub], 15).map((c) => c.name)).toEqual(["Garage"]);
  });

  it("leaves out a generated class only when asked", () => {
    expect(classesOpenAt([outer, generated], 13).map((c) => c.name)).toEqual(["Referee", "Garage"]);
    expect(classesOpenAt([outer, generated], 13, true).map((c) => c.name)).toEqual(["Garage"]);
  });
});
