import { describe, it, expect } from "vitest";
import { collectSystemCalls } from "./system-calls.js";
import { qualifyNestedSymbols } from "./owner-paths.js";
import type { CallInfo, FileAnalysis, FunctionInfo, ProjectAnalysis } from "../types/analysis.js";

const call = (name: string, line: number, extra: Partial<CallInfo> = {}): CallInfo => ({ name, kind: "internal", target: null, line, ...extra });
const service = (name: string, line: number): CallInfo => call(name, line, { systemCall: true });
const fn = (name: string, line: number, endLine: number, calls: CallInfo[]): FunctionInfo =>
  ({ name, line, endLine, params: [], returnType: null, calls }) as unknown as FunctionInfo;
const file = (filePath: string, parts: Partial<FileAnalysis>): FileAnalysis =>
  ({ filePath, language: "x", functions: [], classes: [], imports: [], exports: [], ...parts }) as unknown as FileAnalysis;

const NONE: ReadonlySet<string> = new Set();

describe("collectSystemCalls", () => {
  it("gives one row per function and service, with every line that asks for it", () => {
    const rows = collectSystemCalls([
      file("match/kick.x", {
        functions: [
          fn("kickOff", 3, 20, [service("open file", 9), call("passBall", 7), service("close file", 12), service("open file", 5), service("open file", 9)]),
          fn("passBall", 30, 40, [call("kickOff", 31)]),
        ],
      }),
    ], NONE);
    expect(rows).toEqual([
      { file: "match/kick.x", symbol: "kickOff", symbolLine: 3, name: "open file", lines: [5, 9] },
      { file: "match/kick.x", symbol: "kickOff", symbolLine: 3, name: "close file", lines: [12] },
    ]);
  });

  it("names a method with its class, and is empty where no front end marks a call", () => {
    const withMethod = file("club.x", { classes: [{ name: "Club", line: 1, endLine: 9, methods: [fn("save", 2, 8, [service("write file", 4)])], properties: [] }] as never });
    expect(collectSystemCalls([withMethod], NONE).map((r) => r.symbol)).toEqual(["Club.save"]);
    expect(collectSystemCalls([file("club.x", { functions: [fn("save", 2, 8, [call("write file", 4)])] })], NONE)).toEqual([]);
  });

  it("has none of a vendored file", () => {
    const own = file("match/kick.x", { functions: [fn("kickOff", 1, 9, [service("open file", 2)])] });
    const vendored = file("vendor/whistle.x", { functions: [fn("blow", 1, 9, [service("write file", 2)])] });
    expect(collectSystemCalls([own, vendored], new Set(["vendor/whistle.x"])).map((r) => r.symbol)).toEqual(["kickOff"]);
  });

  it("is spelled by the owner path, as the links of the function are", () => {
    const method = fn("save", 3, 7, [service("write file", 4)]);
    const analysis = file("Club.java", {
      language: "java",
      classes: [
        { name: "Club", line: 1, endLine: 9, methods: [], properties: [] },
        { name: "Kit", line: 2, endLine: 8, methods: [method], properties: [] },
      ] as never,
    });
    const project = { symbolLinks: [], systemCalls: collectSystemCalls([analysis], NONE) } as unknown as ProjectAnalysis;
    qualifyNestedSymbols(project, [analysis]);
    expect(project.systemCalls!.map((r) => r.symbol)).toEqual(["Club.Kit.save"]);
  });
});
