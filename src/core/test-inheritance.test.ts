import { describe, it, expect } from "vitest";
import { confirmInheritedTestMarks } from "./test-inheritance.js";
import type { ClassGraph, ClassInfo, FileAnalysis } from "../types/analysis.js";

const method = (name: string, kind: "case" | "hook", cls: string, inherited?: true): ClassInfo["methods"][number] =>
  ({ name, params: [], returnType: null, isAsync: false, isExported: true, decorators: [], calls: [], line: 1, endLine: 1, testCase: { title: name, path: [cls], kind, ...(inherited ? { inherited } : {}) } }) as ClassInfo["methods"][number];
const file = (filePath: string, ...classes: Array<[string, ClassInfo["methods"]]>): FileAnalysis =>
  ({ filePath, functions: [], classes: classes.map(([name, methods]) => ({ name, methods, properties: [], line: 1, endLine: 1 })) }) as unknown as FileAnalysis;
const graph = (ids: string[], extendsEdges: Array<[string, string]>): ClassGraph =>
  ({
    nodes: ids.map((id) => ({ id, label: id, isExternal: false, isFile: false })),
    edges: extendsEdges.map(([source, target]) => ({ source, target, byKind: { extends: 1 } })),
  }) as unknown as ClassGraph;

describe("confirmInheritedTestMarks", () => {
  it("keeps the guesses of a class below a test base, through a base with no mark of its own (`Bare`), and drops a namesake's", () => {
    const base = file("t/LeagueCase.java", ["LeagueCase", [method("setUp", "hook", "LeagueCase")]]);
    const mid = file("t/Middle.java", ["Middle", [method("testMid", "case", "Middle", true)]]);
    const club = file("t/ClubTest.java", ["ClubTest", [method("testSeats", "case", "ClubTest", true)]]);
    const garage = file("t/GarageTest.java", ["GarageTest", [method("testDoors", "case", "GarageTest", true)]]);
    const bare = file("t/Bare.java", ["Bare", []]);
    const analyses = [base, mid, club, garage, bare];
    const g = graph(
      ["t/LeagueCase.java::LeagueCase", "t/Middle.java::Middle", "t/ClubTest.java::ClubTest", "t/GarageTest.java::GarageTest", "t/Vehicle.java::Vehicle", "t/Bare.java::Bare"],
      [["t/Middle.java::Middle", "t/Bare.java::Bare"], ["t/Bare.java::Bare", "t/LeagueCase.java::LeagueCase"], ["t/ClubTest.java::ClubTest", "t/Middle.java::Middle"], ["t/GarageTest.java::GarageTest", "t/Vehicle.java::Vehicle"]],
    );
    confirmInheritedTestMarks(analyses, g);
    expect(club.classes[0]!.methods[0]!.testCase).toEqual({ title: "testSeats", path: ["ClubTest"], kind: "case" });
    expect(mid.classes[0]!.methods[0]!.testCase?.inherited).toBeUndefined();
    expect(mid.classes[0]!.methods[0]!.testCase).toBeDefined();
    expect(garage.classes[0]!.methods[0]!.testCase).toBeUndefined();
  });

  it("ends a cycle of extends edges without keeping either class", () => {
    const a = file("A.java", ["A", [method("testA", "case", "A", true)]]);
    const b = file("B.java", ["B", [method("testB", "case", "B", true)]]);
    confirmInheritedTestMarks([a, b], graph(["A.java::A", "B.java::B"], [["A.java::A", "B.java::B"], ["B.java::B", "A.java::A"]]));
    expect(a.classes[0]!.methods[0]!.testCase).toBeUndefined();
    expect(b.classes[0]!.methods[0]!.testCase).toBeUndefined();
  });

  it("drops the guesses when the project has no class graph", () => {
    const a = file("A.java", ["A", [method("testA", "case", "A", true)]]);
    confirmInheritedTestMarks([a], undefined);
    expect(a.classes[0]!.methods[0]!.testCase).toBeUndefined();
  });
});
