import { beforeAll, describe, expect, it } from "vitest";
import { loadScalaReader } from "./tree-sitter.js";
import { loadSwiftReader } from "../swift/tree-sitter.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { ParsedStructure } from "../../../types/language-plugin.js";
import type { FileAnalysis } from "../../../types/analysis.js";

/**
 * Scala and Swift write their keywords in lower case: a capitalized function named like one (`When(x)`, `Do(x)`,
 * `Try(x)`) is a call, `when(x)` and `do(x)` are not.
 */
let readScala: (source: string) => ParsedStructure;
let readSwift: (source: string) => ParsedStructure;
beforeAll(async () => {
  readScala = await loadScalaReader();
  readSwift = await loadSwiftReader();
});

const NAMES = ["Shout", "When", "Do", "Try", "Not", "With", "Case"];
const scalaBody = [...NAMES, "while"].map((n) => `    ${n}(1)`).join("\n");
const swiftBody = [...NAMES, "while"].map((n) => `    ${n}(1)`).join("\n");
const SCALA = `object Kw {\n  def run(): Unit = {\n${scalaBody}\n  }\n}\n`;
const SWIFT = `func run() {\n${swiftBody}\n}\n`;
const namesOf = (calls: Array<{ name: string }>) => calls.map((c) => c.name);
const regexCalls = (a: FileAnalysis) => namesOf([...a.functions.flatMap((f) => f.calls), ...a.classes.flatMap((c) => c.methods.flatMap((m) => m.calls))]);

describe("capitalized calls named like a keyword", () => {
  it("Scala tree-sitter reader", () => {
    expect(namesOf(readScala(SCALA).functions[0]!.calls)).toEqual(NAMES);
  });
  it("Swift tree-sitter reader", () => {
    expect(namesOf(readSwift(SWIFT).functions[0]!.calls)).toEqual(NAMES);
  });
  it("Scala and Swift regex readers", () => {
    expect(regexCalls(extractWithRegex(SCALA, "A.scala", "scala"))).toEqual(NAMES);
    expect(regexCalls(extractWithRegex(SWIFT, "A.swift", "swift"))).toEqual(NAMES);
  });
});
