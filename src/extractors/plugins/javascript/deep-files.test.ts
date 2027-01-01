/** Files that are long or deep and still ordinary: none is lost for the stack of the thread, and twice the lines take about twice the steps. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeFileOutcome } from "../../../core/file-analyzer.js";
import { readerFile } from "../../../core/file-reader-testkit.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import { getLanguageForFile } from "../../../parsers/language-map.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { namesHandedOn, namesRead } from "./functions-classes.js";

async function analysisOf(path: string, text: string): Promise<FileAnalysis> {
  const { absolutePath, projectRoot, tsconfigAliases, projectId } = readerFile(path, text);
  const outcome = await analyzeFileOutcome({
    file: { absolutePath, relativePath: path, language: getLanguageForFile(path)! }, sourceText: text, projectRoot, tsconfigAliases: tsconfigAliases!, projectId,
    frameworkIds: [], outputOpts: { outputDir: projectRoot, pretty: false }, verbose: false, deferWrite: true,
  });
  if (!outcome || !("analysis" in outcome)) throw new Error(`${path} is lost`);
  return outcome.analysis;
}

const callsOf = (analysis: FileAnalysis, name: string): string[] => analysis.functions.find((f) => f.name === name)?.calls.map((c) => c.name) ?? [];

/** What stands around the middle, how often, and a call that stands at the bottom. */
const DEEP: [what: string, times: number, before: [string, string], middle: string, after: [string, string]][] = [
  ["a chain of calls", 1_200, ["", "return cars"], "", [".where((car) => car.isNew())", ";"]],
  ["callbacks", 380, ["run((club) => {\n", ""], "kick(club);", ["});\n", ""]],
  ["blocks", 1_500, ["{ ", ""], "kick();", [" }", ""]],
  ["conditions", 900, ["if (club) pass(); else ", ""], "kick();", ["", ""]],
  ["calls of a call", 900, ["pass(", "return "], "kick()", [")", ";"]],
  ["a sum", 1_500, ["", "return kick()"], "", [" +\n    club", ";"]],
  ["lists", 1_900, ["[", "const cars = "], "kick()", ["]", ";"]],
  ["elements", 1_900, ["<div>", "return "], "<Kit onClick={kick} />", ["</div>", ";"]],
];

describe("a deep JavaScript file", () => {
  it.each(DEEP)("is read with %s in one another %i times", async (what, times, [open, before], middle, [close, behind]) => {
    const text = `export class Kit {}\nexport class Car {}\nexport function play(club, cars) {\n${before}${open.repeat(times)}${middle}${close.repeat(times)}${behind}\n}\nexport function last() { shoot(); }\n`;
    const analysis = await analysisOf("club/deep.tsx", text);
    expect(analysis.functions.map((f) => f.name)).toEqual(expect.arrayContaining(["play", "last"]));
    expect(callsOf(analysis, "last")).toEqual(["shoot"]);
    if (what !== "elements" && middle.includes("kick")) expect(callsOf(analysis, "play")).toContain("kick");
  });

  it.each([
    ["zod", 'import { z } from "zod";', "z.object", "z.string()"],
    ["joi", 'import Joi from "joi";', "Joi.object", "Joi.string()"],
    ["typebox", 'import { Type } from "@sinclair/typebox";', "Type.Object", "Type.String()"],
  ])("is read with a schema of %s in a schema 400 times", async (_, loaded, object, leaf) => {
    const text = `${loaded}\nexport const club = ${`${object}({ kit: `.repeat(400)}${leaf}${" })".repeat(400)};\nexport const car = ${object}({ name: ${leaf} });\n`;
    const analysis = await analysisOf("club/schemas.ts", text);
    expect(analysis.exports.map((e) => e.name)).toEqual(["club", "car"]);
  });

  it("is read with a union of 4,000 names, and has the fields of its types", async () => {
    const names = Array.from({ length: 4_000 }, (_, i) => `"kit${i}"`).join("\n  | ");
    const analysis = await analysisOf("club/kits.ts", `export type Kit = ${names};\nexport interface Club { kit: Kit }\nexport function play(kit: Kit) { shoot(kit); }\n`);
    expect(callsOf(analysis, "play")).toEqual(["shoot"]);
  });
});

/** The lines of a long file by their number. */
const LONG: [what: string, before: string, line: (i: number) => string, after: string][] = [
  ["classes that extend another", "", (i) => `export class Car${i} extends Car0 {\n  constructor(private kit: Kit${i}) { super(); }\n  save() { return this.kit.wash(); }\n}`, ""],
  ["instances of a function that a callback uses", "export function play(club: Club) {", (i) => `  const car${i} = new Car();\n  on(() => car${i}.wash());`, "}"],
  ["fields that hold a function", "export class Garage {", (i) => `  car${i}: Car = new Car();\n  wash${i} = () => this.car${i}.wash();`, "}"],
];

describe("a long JavaScript file", () => {
  afterEach(() => void vi.restoreAllMocks());

  it("gives each of very many callbacks the types of the names it reads alone, and of few all that are around it", async () => {
    const callbacks = async (cars: number): Promise<string[][]> => {
      const dialogs = Array.from({ length: cars }, (_, i) => `  const car${i} = ${i > 0 ? `car${i - 1}` : "garage"}.next();\n  modal.open(Dialog, { onSave: (kit: Kit) => car${i}.wash(kit, club) });`);
      const text = `import { Dialog } from "./dialog";\nexport function play(club: Club) {\n  const garage = new Garage();\n${dialogs.join("\n")}\n}\n`;
      const { functions } = await analysisOf("club/dialogs.tsx", text);
      return functions.filter((f) => f.name.includes("onSave")).map((f) => (f.localTypes ?? []).map((l) => l.name));
    };
    const few = await callbacks(20);
    expect(few).toHaveLength(20);
    expect(few[9]).toEqual(expect.arrayContaining(["club", "garage", "car0", "car19"]));
    const many = await callbacks(1_100);
    expect(many).toHaveLength(1_100);
    // The car it washes, and the ones from which that car comes.
    expect(many[900]).toEqual(["car900", "club", "car899", "car898", "car897", "car896"]);
    expect(Math.max(...many.map((names) => names.length))).toBe(6);
  });

  it.each(LONG)("takes steps by its length, not by its square: %s", async (_, before, line, after) => {
    const node = Object.getPrototypeOf((await parseSource("kick();", "typescript", "club.ts")).rootNode);
    const asked = [vi.spyOn(node, "childForFieldName"), vi.spyOn(node, "type", "get")];
    const steps = async (lines: number): Promise<number> => {
      asked.forEach((spy) => spy.mockClear());
      await analysisOf("club/long.ts", [before, ...Array.from({ length: lines }, (_, i) => line(i)), after, ""].join("\n"));
      return asked.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    };
    expect((await steps(1_000)) / (await steps(500))).toBeLessThan(2.2);
  });

  it("knows the names that a body hands on", () => {
    const handed = (text: string) => [...namesHandedOn(text)];
    expect(handed("use(kit)")).toEqual(["kit"]);
    expect(handed("use(car, kit, 1)")).toEqual(["car", "kit", "1"]);
    expect(handed("use({ kit }); use( { car, club })")).toEqual(["kit", "car", "club"]);
    expect(handed('use({ of: kit, "a b": car, [c]: club })')).toEqual(["kit", "car", "club"]);
    expect(handed("<A>{kit}</A>; if (a) {kit}; go(kit.size); use(...kit)")).not.toContain("kit");
  });

  it("knows the names of which a body reads a member", () => {
    const read = (text: string) => [...namesRead(text)];
    expect(read("kit.wash(); car ?.go; club\n  .play()")).toEqual(["kit", "car", "club"]);
    expect(read("this.kit.wash(kit)")).toEqual(["this"]);
    expect(read("$kit.a; _car.b; kit2")).toEqual(["$kit", "_car"]);
  });

  it("answers for each name as the pattern of that name does", () => {
    const parts = ["kit", "car", "$a", "été", ".", "?.", " ", "\n", "(", ")", "{", "}", ",", ":", "]", "'", "=", "a"];
    const escape = (name: string) => name.replace("$", "\\$");
    let seed = 7;
    for (let round = 0; round < 3_000; round++) {
      const text = Array.from({ length: 12 }, () => parts[(seed = (seed * 48271) % 2147483647) % parts.length]).join("");
      for (const name of ["kit", "car", "$a", "été", "a"]) {
        const handed = new RegExp(`(?:[(,]|\\(\\s*\\{|[\\w$'"\\]]\\s*:)\\s*${escape(name)}\\s*[,)}]`).test(text);
        expect([text, name, namesHandedOn(text).has(name)]).toEqual([text, name, handed]);
        if (name !== "été") expect([text, name, namesRead(text).has(name)]).toEqual([text, name, new RegExp(`(?<![\\w$.])${escape(name)}\\s*\\??\\.`).test(text)]);
      }
    }
  });
});
