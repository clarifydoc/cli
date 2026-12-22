import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach } from "../../../core/scan-testkit.js";

/**
 * A bundler gives every scope the same few letters: a call names the declaration of the nearest scope that binds it, never a
 * namesake another scope of the file holds.
 */
const linksOf = async (lines: string[]): Promise<string[]> => {
  const files = await analyzeEach({ "src/bundle.js": [...lines, ""].join("\n") }, { language: "javascript" });
  return buildSymbolLinks(files).map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName}>${l.targetSymbol}@${l.targetLine} ${l.confidence}`).sort();
};
const calls = (links: string[], name: string): string[] => links.filter((l) => l.includes(` ${name}>`));

describe("a module variable whose name wrappers reuse", () => {
  it("takes no value a wrapper's function writes to the wrapper's own variable (real-repo FP)", async () => {
    const links = await linksOf([
      "var u;",
      "function whistle(){return 1}",
      "function card(){return 2}",
      "function setCard(){u=card}",
      "function referee(){u()}",
      "build(((e,t)=>{var u;function start(){u=whistle}function run(){u()}t.exports=run;start()}));",
    ]);
    // The module's own write still reaches its reader.
    expect(calls(links, "u")).toEqual(["referee@5 u>card@3 INFERRED"]);
  });

  it("links a call to the function its wrapper declares, though the module's variable is written", async () => {
    const links = await linksOf([
      "var i=null;",
      "function whistle(){return 1}",
      "function setWhistle(){i=whistle}",
      "build(((e,t)=>{function i(a){return a}function lap(){return i(1)}t.exports=lap}));",
      "build(((e,t)=>{function i(a){return a+1}function race(){return i(2)}t.exports=race}));",
      "function referee(){i()}",
    ]);
    expect(calls(links, "i")).toEqual(["lap@4 i>i@4 EXTRACTED", "race@5 i>i@5 EXTRACTED", "referee@6 i>whistle@2 INFERRED"]);
  });

  it("links a call of a value the module makes to no function another scope hides (real-repo FP)", async () => {
    const links = await linksOf([
      "var t=make();function reset(){t=make()}",
      "function referee(){t(1);t.call(null,2)}",
      "var Club=function(e){function t(n){this.n=n}return t}(Match);",
    ]);
    expect(calls(links, "t")).toEqual([]);
  });

  it("keeps a method of a module's object that is named like the call verb", async () => {
    const links = await linksOf([
      "const garage = make({",
      "  apply() { return 1; },",
      "});",
      "const car = {",
      "  apply() { return 2; },",
      "  init() { car.apply(); },",
      "};",
      "function reset() { car = make(); }",
    ]);
    expect(calls(links, "car.apply")).toEqual(["car.init@6 car.apply>car.apply@5 EXTRACTED"]);
  });

  it("keeps the function a callback hook wraps and the one a factory hands back", async () => {
    const links = await linksOf([
      "function useKit(){function save(){return 1}return save}",
      "function Garage(){const park=useCallback(()=>{return 2},[]);function go(){park()}return go}",
      "function Bay(){const save=useKit();function go(){save()}return go}",
    ]);
    expect(calls(links, "park").some((l) => l.includes("park>Garage.park@2") || l.includes("park>park@2"))).toBe(true);
    expect(calls(links, "save").some((l) => l.includes("save@1"))).toBe(true);
  });
});

describe("a wrapper's function named like a top-level class", () => {
  it("is what a call in the wrapper runs, not the class's constructor (real-repo FP)", async () => {
    const links = await linksOf([
      "class Club{constructor(){this.a=1}}",
      "function lap(){return new Club()}",
      "build(((e,t)=>{function Club(){return 2}function go(){Club();new Club()}t.exports=go}));",
    ]);
    expect(calls(links, "Club")).toEqual(["go@3 Club>Club@3 EXTRACTED", "lap@2 Club>Club.constructor@1 EXTRACTED"]);
  });

  it("is told from a class on the same line by its column", async () => {
    const links = await linksOf([
      "class Bay{constructor(a){this.a=a}}build(((e,t)=>{function Bay(){return 3}function go(){Bay()}t.exports=go}));function park(){return new Bay(1)}",
    ]);
    expect(calls(links, "Bay")).toEqual(["go@1 Bay>Bay@1 EXTRACTED", "park@1 Bay>Bay.constructor@1 EXTRACTED"]);
  });

  it("leaves a function that is its own class alone", async () => {
    const links = await linksOf([
      "function Match(a){this.a=a}",
      "Match.prototype.lap=function(){return 1};",
      "function go(){return new Match(1)}",
    ]);
    expect(calls(links, "Match")).toHaveLength(1);
  });
});

describe("wrappers that each declare a function of one name", () => {
  it("leaves no tie between them", async () => {
    const links = await linksOf([
      "build(((e,t)=>{function n(){return 2}",
      "function go(){n()}t.exports=go}));build(((e,t)=>{",
      "function n(){return 5}",
      "function stay(){n()}t.exports=stay}));",
    ]);
    expect(calls(links, "n")).toEqual(["go@2 n>n@1 EXTRACTED", "stay@4 n>n@3 EXTRACTED"]);
  });
});

describe("callbacks inside one another, or side by side, that declare one name", () => {
  it("links a call to the innermost, wherever the outer namesake is written (real-repo FP)", async () => {
    const links = await linksOf([
      'define(["kit"], function (kit) {',
      "  build(function () {",
      "    function lift() { return wash(1); }",
      "    function wash(b) { return b; }",
      "    use(lift);",
      "  });",
      "  function wash(b) { return b + 1; }",
      "  function draw() { return wash(2); }",
      "  use(draw);",
      "});",
    ]);
    expect(calls(links, "wash")).toEqual(["draw@8 wash>wash@7 EXTRACTED", "lift@3 wash>wash@4 EXTRACTED"]);
  });

  it("does so on minified lines", async () => {
    const links = await linksOf([
      "define((function(){build((function(){function u(){return v(1)}function v(b){return b}use(u)}));",
      "function v(b,c){return b+1}function w(){return v(2)}use(w)}));",
    ]);
    expect(calls(links, "v")).toEqual(["u@1 v>v@1 EXTRACTED", "w@2 v>v@2 EXTRACTED"]);
  });

  it("keeps the helpers of two callbacks of one function apart (real-repo FP)", async () => {
    const links = await linksOf([
      "export function season(build) {",
      "  build(() => {",
      "    const row = (b) => b;",
      "    const lift = () => row(1);",
      "    lift();",
      "  });",
      "  build(() => {",
      "    const row = (b) => b + 1;",
      "    const drop = () => row(2);",
      "    drop();",
      "  });",
      "}",
    ]);
    expect(calls(links, "row")).toEqual(["drop@9 row>row@8 EXTRACTED", "lift@4 row>row@3 EXTRACTED"]);
  });

  it("reads a callback's helper from no call outside the callback", async () => {
    const links = await linksOf([
      "function polish() { return 0; }",
      "export function yard(build) {",
      "  build(() => {",
      "    const polish = () => 2;",
      "    const go = () => polish();",
      "    go();",
      "  });",
      "  polish();",
      "}",
    ]);
    expect(calls(links, "polish")).toEqual(["go@5 polish>polish@4 EXTRACTED", "yard@8 polish>polish@1 EXTRACTED"]);
  });

  it("links a callback's helper that is named like the function around the callback", async () => {
    const links = await linksOf([
      "export function wash(build) {",
      "  build(() => {",
      "    function wash() { return 1; }",
      "    function lift() { return wash(); }",
      "    lift();",
      "  });",
      "}",
    ]);
    expect(calls(links, "wash")).toEqual(["lift@4 wash>wash@3 EXTRACTED"]);
  });

  it("leaves two namesakes no scope tells apart as they were: the first", async () => {
    const links = await linksOf([
      "export function pit(fast) {",
      "  if (fast) {",
      "    var next = function () { return 1; };",
      "    next();",
      "  } else {",
      "    var next = function () { return 2; };",
      "    fast.push(next);",
      "  }",
      "}",
    ]);
    expect(calls(links, "next").filter((l) => l.startsWith("pit@4"))).toEqual(["pit@4 next>next@3 EXTRACTED"]);
  });

  it("guesses the helper a callback hands on for a loop variable of its name", async () => {
    const links = await linksOf([
      "export function garage() {",
      "  const waiting = new Set();",
      "  const openAll = () => { for (const release of waiting) release(); };",
      "  return new Promise((done) => {",
      "    const release = () => { waiting.delete(release); done(); };",
      "    waiting.add(release);",
      "    openAll();",
      "  });",
      "}",
    ]);
    expect(calls(links, "release").filter((l) => l.startsWith("openAll"))).toEqual(["openAll@3 release>release@5 INFERRED"]);
  });

  it("guesses none for one the callback only calls", async () => {
    const links = await linksOf([
      "export function garage(jobs) {",
      "  const openAll = () => { for (const release of jobs) release(); };",
      "  jobs.map(() => {",
      "    const release = () => 1;",
      "    release();",
      "  });",
      "  openAll();",
      "}",
    ]);
    expect(calls(links, "release")).toEqual(["garage@5 release>release@4 EXTRACTED"]);
  });

  it("prefers the function value of a block around the call to its function's own", async () => {
    const links = await linksOf([
      "define(function () {",
      "  if (open) {",
      "    const tow = () => 1;",
      "    const pull = () => tow();",
      "    pull();",
      "  }",
      "  const tow = () => 2;",
      "  const drag = () => tow();",
      "  drag();",
      "});",
    ]);
    expect(calls(links, "tow")).toEqual(["drag@8 tow>tow@7 EXTRACTED", "pull@4 tow>tow@3 EXTRACTED"]);
  });
});

describe("the name a class expression gives itself", () => {
  it("is that class inside it, not a function of the file (real-repo FP)", async () => {
    const links = await linksOf([
      "var fan=function(){function e(){}return function(t){return new e}}(),Club=class e{static make(t){return new e(t.position)}};",
      "var Match=class e{static make(){return new e(1)}static wrap(){function e(){return 2}return e()}};",
      "const Car=class Car{static make(){return new Car()}};",
    ]);
    expect(calls(links, "e").filter((l) => l.includes(".make"))).toEqual([]);
    expect(calls(links, "Car")).toEqual(["Car.make@3 Car>Car@3 EXTRACTED"]);
  });
});
