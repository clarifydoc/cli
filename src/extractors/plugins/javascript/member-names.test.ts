import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach, scanFiles } from "../../../core/scan-testkit.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import { declaredAt } from "./name-binding.js";

/** A function held only as a member of an export (`exports.kickOff = function () {…}`) binds no name: a bare call in the file never runs it. */
const linksOf = async (sources: Record<string, string[]>): Promise<string[]> => {
  const files: Awaited<ReturnType<typeof analyzeEach>> = [];
  for (const [path, lines] of Object.entries(sources)) {
    files.push(...await analyzeEach({ [path]: [...lines, ""].join("\n") }, { language: /\.tsx?$/.test(path) ? "typescript" : "javascript" }));
  }
  return buildSymbolLinks(files).filter((l) => l.relation !== "reference")
    .map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName}>${l.targetFile}:${l.targetSymbol}@${l.targetLine} ${l.confidence}`).sort();
};

describe("a bare call beside a function held as a member of its name", () => {
  it("runs the private function, not the export that calls it", async () => {
    expect(await linksOf({ "match.js": [
      "function kickOff(e) { return e + 1; }",
      "exports.kickOff = function (e) { return kickOff(e); };",
      "function race() { return kickOff(2); }",
    ] })).toEqual(["kickOff@2 kickOff>match.js:kickOff@1 EXTRACTED", "race@3 kickOff>match.js:kickOff@1 EXTRACTED"]);
    expect(await linksOf({ "match.js": [
      "function kickOff(e) { return e + 1; }",
      "module.exports = { kickOff: function (e) { return kickOff(e); } };",
    ] })).toEqual(["kickOff@2 kickOff>match.js:kickOff@1 EXTRACTED"]);
  });

  it("does so for a method of a default export and a function of a namespace, in TypeScript too", async () => {
    expect(await linksOf({ "match.ts": [
      "function start(api: string) { return api; }",
      "export default {",
      "  start(club: string) { return start(club); },",
      "};",
    ] })).toEqual(["start@3 start>match.ts:start@1 EXTRACTED"]);
    expect(await linksOf({ "club.js": [
      "function merge(a) { return a; }",
      "Club.merge = function (a) { return merge(a); };",
      "merge({});",
    ] })).toEqual(["<setup>@3 merge>club.js:merge@1 EXTRACTED", "merge@2 merge>club.js:merge@1 EXTRACTED"]);
  });

  it("keeps the recursion of a function with a name, of its own or a variable's", async () => {
    expect(await linksOf({ "match.js": [
      "function kickOff(e) { return e; }",
      "exports.kickOff = function kickOff(e) { return e ? kickOff(e - 1) : 0; };",
      "exports.whistle = function whistle(e) { return e ? whistle(e - 1) : 0; };",
    ] })).toEqual(["kickOff@2 kickOff>match.js:kickOff@2 EXTRACTED", "whistle@3 whistle>match.js:whistle@3 EXTRACTED"]);
    // The variable may be the export itself.
    expect(await linksOf({ "match.js": [
      "exports.kickOff = function (e) { return e ? kickOff(e - 1) : 0; };",
      "const kickOff = exports.kickOff;",
    ] })).toEqual(["kickOff@1 kickOff>match.js:kickOff@1 EXTRACTED"]);
  });

  it("runs what an import, a require or a factory's result gives the name (real-repo FP)", async () => {
    const api = { "api.js": ["export function saveClub(id) { return id; }", "export function loadClub(id) { return id; }"] };
    expect(await linksOf({ ...api, "store.js": [
      "import { saveClub } from './api';",
      "export default {",
      "  saveClub(id) { return saveClub(id); },",
      "};",
    ] })).toEqual(["saveClub@3 saveClub>api.js:saveClub@1 EXTRACTED"]);
    expect(await linksOf({ ...api, "controller.js": [
      "const { saveClub, loadClub: readClub } = require('./api');",
      "exports.saveClub = async (req) => { await saveClub(req.id); };",
      "exports.readClub = async (req) => { await readClub(req.id); };",
    ] })).toEqual(["readClub@3 readClub>api.js:loadClub@2 EXTRACTED", "saveClub@2 saveClub>api.js:saveClub@1 EXTRACTED"]);
    expect(await linksOf({
      "useClub.js": ["export function useClub() {", "  function refresh() { return 1; }", "  return { refresh };", "}"],
      "page.js": ["import { useClub } from './useClub';", "const { refresh } = useClub();", "export default { refresh() { return refresh(); } };"],
    })).toContain("refresh@3 refresh>useClub.js:refresh@2 INFERRED");
  });

  it("links nothing where nothing in the file binds the name, and reads it by what it is then", async () => {
    expect(await linksOf({ "match.js": ["exports.kickOff = function (e) { return kickOff(e); };", "RegExp.escape = function (t) { return t; };", "escape('x');"] })).toEqual([]);
    const [file] = await analyzeEach({ "club.js": "export default { fetch() { return fetch('/api/clubs'); } };\n" }, { language: "javascript" });
    expect(file!.functions.find((f) => f.name === "fetch")!.calls.map((c) => c.kind)).toEqual(["api-call"]);
  });

  it("keeps the call of a member the global object may hold", async () => {
    expect(await linksOf({ "horn.js": [
      "window.honk = function (n) { return n ? honk(n - 1) : 0; };",
      "function beep() { return honk(1); }",
    ] })).toEqual(["beep@2 honk>horn.js:honk@1 EXTRACTED", "honk@1 honk>horn.js:honk@1 EXTRACTED"]);
  });

  it("reads a name a parameter binds as the value handed in", async () => {
    expect(await linksOf({ "match.js": ["exports.kickOff = function (kickOff) { return [1].map((x) => kickOff(x)); };"] })).toEqual([]);
  });

  it("keeps the member where a call may hand it back", async () => {
    expect(await linksOf({ "horn.js": [
      "Garage.honk = function (n) { return n; };",
      "const honk = Garage.honk.bind(Garage);",
      "function beep() { return honk(1); }",
      "Garage.tow = (n) => n;",
      "const { tow } = bindAll(Garage);",
      "function drag() { return tow(1); }",
      "Garage.scout = (n) => n;",
      "const Bay = Garage;",
      "function kit() { return Bay; }",
      "const { scout } = kit();",
      "function look() { return scout(1); }",
    ] })).toEqual(expect.arrayContaining(["beep@3 honk>horn.js:honk@1 EXTRACTED", "drag@6 tow>horn.js:tow@4 EXTRACTED", "look@11 scout>horn.js:scout@7 EXTRACTED"]));
  });

  it("runs the wrapper that a variable of the name holds, which runs the member", async () => {
    expect(await linksOf({ "horn.js": [
      "Garage.wash = async function () { return 1; };",
      "const wash = debounce(Garage.wash, 10);",
      "exports.clean = async () => { await wash(); };",
    ] })).toEqual(expect.arrayContaining(["clean@3 wash>horn.js:wash@2 EXTRACTED"]));
  });

  it("states no declaration for a variable that is given the member later", async () => {
    for (const later of ["pass = League.pass;", "if (window.fast) { pass = League.pass; }", "({ pass } = League);"]) {
      expect(await linksOf({ "match.js": ["let pass = (n) => n;", "League.pass = (n) => n + 1;", later, "function play() { return pass(1); }"] }))
        .toEqual(["play@4 pass>match.js:pass@2 AMBIGUOUS"]);
    }
  });

  it("reads a require inside a bundle as a module that may stand in the same file (real-repo FP)", async () => {
    const bay = ['define("league/bay", ["require", "exports"], function (require, exports) {', "  function kickOff(e) { return e + 1; }", "  exports.kickOff = kickOff;", "});"];
    const car = ['define("league/car", ["require", "exports"], function (require, exports) {', "  function Car() {}", "  Car.prototype.kickOff = function (e) { return e; };", "});"];
    const match = ['define("league/match", ["require", "exports"], function (require, exports) {', '  var kickOff = require("./bay").kickOff;', "  function play(club) { club.on('start', kickOff); }", "});"];
    expect(await linksOf({ "bundle.js": [...bay, ...car, ...match] })).toContain("play@11 kickOff>bundle.js:kickOff@2 EXTRACTED");
    // A module that exports the function as a member only, loaded by a parameter of the function around the other one.
    const park = ["  bay: function (module, exports, req) { exports.park = function () { return 1; }; },", "  car: function (module, exports, req) {", '    var park = req("./bay").park;', "    exports.drive = function () { return park(); };", "  },"];
    const tree = await parseSource(["run({", ...park, "});"].join("\n"), "javascript" as never, "kit.js");
    const site = (text: string) => tree!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!).find((n) => n.text === text)!;
    expect(declaredAt(site("park"), "park")).toBeNull();
    const alone = await parseSource(['define(function (require, exports) { var park = require("./bay").park; exports.park = function () { return park(); }; });'].join("\n"), "javascript" as never, "bay.js");
    expect(declaredAt(alone!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!).find((n) => n.text === "park")!, "park")).toBe("outside");
  });

  it("reads neither a type import, an alias nor a copy onto the global object as nothing", async () => {
    // The type binds no value: nothing in the file gives the name.
    expect(await linksOf({ "types.ts": ["export type lap = number;", "export type turn = number;"], "race.ts": [
      "import type { lap } from './types';",
      "import { type turn } from './types';",
      "League.lap = function (n: number) { return n; };",
      "League.turn = function (n: number) { return n; };",
      "function race() { return lap(1) + turn(1); }",
    ] })).toEqual(["race@5 lap>race.ts:lap@3 EXTRACTED", "race@5 turn>race.ts:turn@4 EXTRACTED"]);
    const copied = await parseSource("Object.assign(window, { beep(n) { return beep(n - 1); } });", "javascript" as never, "horn.js");
    expect(declaredAt(copied!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!).find((n) => n.text === "beep")!, "beep")).toBeNull();
    expect(await linksOf({ "club.ts": ["Club.tackle = function (n: number) { return n; };", "import tackle = Club.tackle;", "function defend() { return tackle(1); }"] }))
      .toEqual(["defend@3 tackle>club.ts:tackle@1 EXTRACTED"]);
    expect(await linksOf({ "club.js": ["exports.lineup = function (n) { return n; };", "Object.assign(global, exports);", "function pick() { return lineup(1); }"] }))
      .toEqual(["pick@3 lineup>club.js:lineup@1 EXTRACTED"]);
  });

  it("leaves a template's name to the component's own member", async () => {
    const { summary, done } = await scanFiles({ "club.vue": [
      "<template>",
      "  <p>{{ label(1) }}</p>",
      "</template>",
      "<script>",
      "function label(n) { return n; }",
      "export default {",
      "  methods: { label(n) { return label(n); } },",
      "};",
      "</script>",
      "",
    ].join("\n") });
    try {
      expect(summary.symbolLinks!.map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.targetSymbol}@${l.targetLine}`).sort()).toEqual(["<setup>@2 label@7", "label@7 label@5"]);
    } finally {
      await done();
    }
  });

  it("reads a wide import and a long initializer once", async () => {
    const names = Array.from({ length: 8000 }, (_, i) => `lap${i}`);
    const wide = await parseSource([`import { ${names.join(", ")} } from "./laps";`, "exports.lap1 = () => lap1();"].join("\n"), "javascript" as never, "laps.js");
    const calls = Array.from({ length: 4000 }, () => "wash();").join("\n");
    const long = await parseSource(["exports.wash = () => 1;", `const wash = build([${names.map((n) => `"${n} of the season"`).join(", ")}]);`, calls].join("\n"), "javascript" as never, "wash.js");
    const at = performance.now();
    for (const [tree, name] of [[wide, "lap1"], [long, "wash"]] as const) {
      const sites = tree!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!).filter((n) => n.text === name);
      expect(new Set(sites.map((s) => declaredAt(s, name)))).toEqual(new Set(["outside"]));
    }
    expect(performance.now() - at).toBeLessThan(3000);
  }, 30_000);

  it("asks a wide file once", async () => {
    const lines = Array.from({ length: 6000 }, (_, i) => `  lap${i}(e) { return lap${i}(e) + run({ go: () => ${i} }, () => e); },`);
    const tree = await parseSource(["module.exports = {", ...lines, "};"].join("\n"), "javascript" as never, "kit.js");
    const sites = tree!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!);
    const at = performance.now();
    const answers = sites.map((s) => declaredAt(s, s.text));
    expect(performance.now() - at).toBeLessThan(3000);
    expect(answers.filter((a) => a === "outside")).toHaveLength(6000);
  }, 30_000);
});
