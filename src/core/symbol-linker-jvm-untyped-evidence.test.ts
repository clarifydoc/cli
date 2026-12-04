import { describe, it, expect } from "vitest";
import "../extractors/registry.js";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { CallInfo, FileAnalysis, FunctionInfo, TypeReference } from "../types/analysis.js";

const call = (name: string, line: number): CallInfo => ({ name, kind: "internal", target: null, line });
const fn = (name: string, line: number, endLine: number, calls: CallInfo[] = []): FunctionInfo =>
  ({ name, line, endLine, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [] });
const cls = (name: string, line: number, endLine: number, methods: FunctionInfo[]) =>
  ({ name, kind: "class", extends: null, implements: [], methods, properties: [], decorators: [], line, endLine });
const ref = (typeName: string, filePath: string): TypeReference =>
  ({ rawType: typeName, typeName, usageKind: "parameter", sourceFile: filePath, sourceLine: 2, sourceSymbol: "x" } as unknown as TypeReference);
const file = (filePath: string, classes: unknown[], typeReferences: TypeReference[] = []): FileAnalysis =>
  ({ filePath, projectId: "root", language: "java", functions: [], classes, imports: [], exports: [], routes: [], dataSources: [], typeReferences } as unknown as FileAnalysis);

/**
 * `whistle.blow()` on a local the reader cannot type links by the one project definition of `blow` only when the
 * file shows the target's class (a type it names): a library's `blow` called from a file beside a project class that
 * happens to define it is the library's, and no list of library names has to grow to say so.
 */
describe("an untyped Java local links by a unique name only with the target's class in sight", () => {
  const decl = file("league/Referee.java", [cls("Referee", 1, 9, [fn("blow", 2, 2)])]);
  const strangerPath = "elsewhere/Kickoff.java";
  const stranger = file(strangerPath, [cls("Kickoff", 1, 9, [fn("run", 2, 8, [call("whistle.blow", 3)])])]);
  const informedPath = "league/Fixture.java";
  const informed = file(informedPath, [cls("Fixture", 1, 9, [fn("run", 2, 8, [call("whistle.blow", 3)])])], [ref("Referee", informedPath)]);
  const targets = (files: FileAnalysis[]) => buildSymbolLinks([decl, ...files]).filter((l) => l.callName === "whistle.blow").map((l) => l.targetSymbol);

  it("takes no link when the file never shows the class", () => {
    expect(targets([stranger])).toEqual([]);
  });
  it("links when the file names a class that extends the target's", () => {
    const subPath = "league/Linesman.java";
    const sub = file(subPath, [{ ...cls("Linesman", 1, 3, []), extends: "Referee" }]);
    const user = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("whistle.blow", 3)])])], [ref("Linesman", "elsewhere/Bench.java")]);
    expect(buildSymbolLinks([decl, sub, user]).filter((l) => l.callName === "whistle.blow").map((l) => l.targetSymbol)).toEqual(["Referee.blow"]);
  });
  it("links when the receiver is named for the class", () => {
    const named = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("referee.blow", 3)])])]);
    expect(buildSymbolLinks([decl, named]).filter((l) => l.callName === "referee.blow").map((l) => l.targetSymbol)).toEqual(["Referee.blow"]);
  });
  it("links when the receiver's first word names the class and it has two words (real-repo FP)", () => {
    const props = file("league/RefereeProperties.java", [cls("RefereeProperties", 1, 9, [fn("whistleCount", 2, 2)])]);
    const named = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("refereeProps.whistleCount", 3)])])]);
    expect(buildSymbolLinks([props, named]).filter((l) => l.callName === "refereeProps.whistleCount").map((l) => l.targetSymbol)).toEqual(["RefereeProperties.whistleCount"]);
  });
  it("never takes a word for part of another, nor a single word for a longer class name", () => {
    const decls = file("league/Names.java", [
      cls("Asset", 1, 3, [fn("add", 2, 2)]),
      cls("PriceService", 4, 6, [fn("quote", 5, 5)]),
      cls("ListingService", 7, 9, [fn("publish", 8, 8)]),
      cls("UserService", 10, 12, [fn("register", 11, 11)]),
    ]);
    const callers = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("set.add", 3), call("ice.quote", 4), call("list.publish", 5), call("user.register", 6)])])]);
    expect(buildSymbolLinks([decls, callers]).filter((l) => l.sourceSymbol.endsWith("run")).map((l) => l.callName)).toEqual([]);
  });
  it("links when the file constructs the class, however it is spelled", () => {
    const built = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("Referee", 3), call("whistle.blow", 4)])])]);
    expect(targets([built])).toEqual(["Referee.blow"]);
    const trailing = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("remember", 3), call("Referee", 3), call("whistle.blow", 4)])])]);
    expect(targets([trailing])).toEqual(["Referee.blow"]);
  });
  it("links when the file declares a property or field of the class's type", () => {
    const held = file("elsewhere/Bench.java", [{ ...cls("Bench", 1, 9, [fn("run", 2, 8, [call("whistle.blow", 4)])]), properties: [{ name: "boss", type: "Referee?" }] }]);
    expect(targets([held])).toEqual(["Referee.blow"]);
  });
  it("links within the caller's own directory or package when the receiver's last word is the class's", () => {
    const staffDecl = file("league/RefereeStaff.java", [cls("RefereeStaff", 1, 9, [fn("rotate", 2, 2)])]);
    const sameDir = file("league/Fixture.java", [cls("Fixture", 1, 9, [fn("run", 2, 8, [call("staff.rotate", 3), call("whistle.rotate", 4)])])]);
    const linked = buildSymbolLinks([staffDecl, sameDir]).filter((l) => l.sourceSymbol.endsWith("run")).map((l) => l.callName);
    expect(linked).toEqual(["staff.rotate"]);
    const samePackage = file("elsewhere/Bench.java", [cls("Bench", 1, 9, [fn("run", 2, 8, [call("staff.rotate", 3)])])]);
    (samePackage as unknown as { packageName: string }).packageName = "league.club";
    (staffDecl as unknown as { packageName: string }).packageName = "league.club";
    expect(buildSymbolLinks([staffDecl, samePackage]).filter((l) => l.callName === "staff.rotate").map((l) => l.targetSymbol)).toEqual(["RefereeStaff.rotate"]);
  });
  it("links when the file names the class", () => {
    expect(targets([informed])).toEqual(["Referee.blow"]);
  });
});
