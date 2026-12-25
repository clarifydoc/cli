import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { analyzeEach } from "../../../core/scan-testkit.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import { declaredAt } from "./name-binding.js";
import { nameBindingFields } from "../../shared/name-binding-fields.js";

/** A called or handed-on name is the declaration the scopes of the syntax tree bind it to (`CallInfo.declaredAt`), never a namesake. */
const linksOf = async (lines: string[], file = "src/bundle.js"): Promise<string[]> => {
  const files = await analyzeEach({ [file]: [...lines, ""].join("\n") }, { language: /\.tsx?$/.test(file) ? "typescript" : "javascript" });
  return buildSymbolLinks(files).map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName}>${l.targetSymbol}@${l.targetLine} ${l.confidence}`).sort();
};
const calls = (links: string[], name: string): string[] => links.filter((l) => l.includes(` ${name}>`));

describe("a call whose name several scopes of the file declare", () => {
  it("runs the top-level function, not the later namesake of a wrapper written as a function expression (real-repo FP)", async () => {
    const links = await linksOf([
      "function lap(){return 1}",
      "function referee(){return lap()}",
      "var kit={modules:[function(e,t){function lap(){return 2}t.exports=lap},function(e,t){function lap(){return 3}function race(){return lap()}t.exports=race}]};",
    ]);
    expect(calls(links, "lap").filter((l) => /^(?:referee|race)@/.test(l))).toEqual(["race@3 lap>lap@3 EXTRACTED", "referee@2 lap>lap@1 EXTRACTED"]);
  });

  it("runs no function where a wrapper's own variable holds a value", async () => {
    const links = await linksOf([
      "function owns(){return 1}",
      "build(function(e,t){var owns=Object.prototype.hasOwnProperty;function card(a){return owns.call(a,1)}function pass(){return owns(2)}t.exports=[card,pass]});",
      "function referee(){return owns()}",
    ]);
    expect(calls(links, "owns")).toEqual(["referee@3 owns>owns@1 EXTRACTED"]);
  });

  it("runs no function where a parameter of a wrapper in a list binds the name", async () => {
    const links = await linksOf([
      "function w(){return 1}",
      "var kit=[function(f,g,w){var b=w(8);function Car(){b.call(this)}f.exports=Car},function(f,g,w){function park(){return w(2)}f.exports=park}];",
      "function b(){return w()}",
    ]);
    expect(calls(links, "w")).toEqual(["b@3 w>w@1 EXTRACTED"]);
    expect(calls(links, "b")).toEqual([]);
  });

  it("runs no function where a parameter of an outer function binds the name (real-repo FP)", async () => {
    const links = await linksOf([
      "function pass(k){return k}",
      "var play=function(pass){var go=function(){return pass(1)};return go};",
      "function referee(){return pass(2)}",
    ]);
    expect(calls(links, "pass")).toEqual(["referee@3 pass>pass@1 EXTRACTED"]);
  });

  it("runs itself, not a namesake, where a function expression calls its own name (real-repo FP)", async () => {
    const links = await linksOf(["var walk=function lap(p,x){return p?lap(p.left,x):0};", "function lap(k){return k}", "function referee(){return lap(1)}"]);
    expect(calls(links, "lap")).toEqual(["referee@3 lap>lap@2 EXTRACTED"]);
  });

  it("reaches no function an IIFE or a returned function expression hides", async () => {
    const links = await linksOf([
      "function whistle(){var t=make();return t(1)}",
      "var kit=(function(){function t(){return 2}return {run:t}})();",
      "function club(){return function(){function t(){return 3}return t()}}",
      "function bench(){return function(){function s(){return t()}function t(){return 4}return s}}",
    ]);
    expect(calls(links, "t").filter((l) => l.startsWith("whistle"))).toEqual([]);
    expect(calls(links, "t").filter((l) => !l.startsWith("whistle")).map((l) => l.replace(/^\S*@/, "@"))).toEqual(["@4 t>t@4 EXTRACTED", "@3 t>t@3 EXTRACTED"].sort());
  });

  it("links the arrow of a block, wherever its wrapper stands", async () => {
    const links = await linksOf([
      "var kit=[function(e,t){if(e){t.a=1}else{let t=(a)=>a+1;const n=()=>t(1);n()}}];",
      "function t(){return 3}",
      "function referee(){return t()}",
    ]);
    expect(calls(links, "t").map((l) => l.replace(/^\S*@/, "@"))).toEqual(["@1 t>t@1 EXTRACTED", "@3 t>t@2 EXTRACTED"]);
  });

  it("keeps the calls of one function apart where its blocks bind different functions", async () => {
    const links = await linksOf([
      "export function season(build) {",
      "  build(function () { function row() { return 1; } row(); });",
      "  build(function () { function row() { return 2; } row(); });",
      "  row();",
      "}",
      "function row() { return 3; }",
    ]);
    expect(calls(links, "row")).toEqual(["season@2 row>row@2 EXTRACTED", "season@3 row>row@3 EXTRACTED", "season@4 row>row@6 EXTRACTED"]);
  });

  it("runs the function a statement assigns the wrapper's variable", async () => {
    const links = await linksOf([
      "function drive(){return 1}",
      "build(function(e){var drive;drive=function(){return 2};function go(){return drive()}e.exports=go});",
    ]);
    expect(calls(links, "drive").filter((l) => l.includes(">drive@1"))).toEqual([]);
  });

  it("hands on the function in scope, never a namesake (real-repo FP)", async () => {
    const links = await linksOf([
      "function lap(){return 1}",
      "build(function(e,t){var lap=make();function go(){queue(lap)}t.exports=go});",
      "build(function(e,t){function lap(){return 2}function run(){queue(lap)}t.exports=run});",
      "function referee(){queue(lap)}",
    ]);
    expect(calls(links, "lap")).toEqual(["referee@4 lap>lap@1 EXTRACTED", "run@3 lap>lap@3 EXTRACTED"]);
  });

  it("takes no name an export gives another function for the module's own variable", async () => {
    const links = await linksOf([
      "var tn=load(1),kick=wrap(tn());",
      "function shoot(){return 2}",
      "export{shoot as tn,kick as go};",
    ]);
    expect(calls(links, "tn")).toEqual([]);
  });
});

describe("a class several scopes of the file declare", () => {
  it("is the one the scope binds, with its constructor, whichever the file lists last", async () => {
    const links = await linksOf([
      "class Car { constructor(a) { this.a = a; } }",
      "class Van { go() {} }",
      "export function park() { return [new Car(1), new Van(1)]; }",
      "export function garage() { class Car { constructor(a, b) {} } class Van { constructor(a) {} } return [new Car(1, 2), new Van(1)]; }",
      "export function wash() { const Car = make(); return new Car(1); }",
    ], "src/car.ts");
    expect([...calls(links, "Car"), ...calls(links, "Van")].filter((l) => !l.startsWith("garage")).map((l) => l.replace(/>[\w.]*?(\.constructor)?@/, ">$1@")))
      .toEqual(["park@3 Car>.constructor@1 EXTRACTED", "park@3 Van>@2 EXTRACTED"]);
  });
});

describe("a parameter a closure of the function calls", () => {
  const lap = (handed: string): string[] => [
    "export function createLap(doc, logLap = () => {}) {",
    "  const start = (event) => { logLap(event); };",
    "  watch(doc).on(\"start\", start);",
    "}",
    "export default {",
    "  initialize() {",
    "    if (doc) {",
    "      const logLap = (...args) => { print(args); };",
    `      createLap(doc, ${handed}); keep(logLap);`,
    "    }",
    "  },",
    "};",
  ];

  it("is likely the function a caller hands on by name (real-repo FN)", async () => {
    expect(calls(await linksOf(lap("logLap"), "src/lap.js"), "logLap").filter((l) => l.startsWith("start@"))).toEqual(["start@2 logLap>logLap@8 INFERRED"]);
  });

  it("is no function of the name where the caller hands another value on", async () => {
    expect(calls(await linksOf(lap("other"), "src/lap.js"), "logLap").filter((l) => l.startsWith("start@"))).toEqual([]);
  });
});

describe("what the binding leaves alone", () => {
  it("keeps a hook's wrapped callback, never the helper another hook gives back", async () => {
    const links = await linksOf([
      "function useKit() { function save() { return 1; } return { save }; }",
      "export function Bay() { const save = useCallback(() => 2, []); function park() { save(); } return park; }",
    ]);
    expect(calls(links, "save").filter((l) => l.startsWith("park"))).toEqual(["park@2 save>save@2 EXTRACTED"]);
  });

  it("states nothing where the file declares the name once, or a scope declares it twice", async () => {
    const [file] = await analyzeEach({ "src/club.js": [
      "function once(){return 1}function a(){once()}",
      "function b(){function twice(){return 1}function twice(){return 2}twice()}",
      "function c(){function other(){}}function other(){}function d(){other()}",
    ].join("\n") }, { language: "javascript" });
    const stated = file!.functions.flatMap((f) => f.calls.filter((c) => c.declaredAt).map((c) => `${f.name} ${c.name}@${c.declaredAt!.line}`));
    expect(stated).toEqual(["d other@3"]);
  });

  it("keeps the function a module loaded in place gives under an imported name (real-repo FN)", async () => {
    const files = await analyzeEach({
      "src/club.js": "export function useClub() { return 1; }\n",
      "src/routes.js": [
        'import { useClub } from "./club.js";',
        "export const routes = { open: async () => { const { useClub } = await import(\"./club.js\"); return useClub(); } };",
        "export function season() { return useClub(); }",
      ].join("\n"),
    }, { language: "javascript" });
    const links = buildSymbolLinks(files).filter((l) => l.callName === "useClub" && l.sourceLine > 1).map((l) => `${l.sourceLine} ${l.targetFile}:${l.targetSymbol}`).sort();
    expect(links).toEqual(["2 src/club.js:useClub", "3 src/club.js:useClub"]);
  });

  it.each([["_dereq_", '_dereq_("./card")'], ["e", 'e("./card")']])("keeps the function another module of the bundle gives through its loader `%s` (real-repo FN)", async (loader, load) => {
    const bundle = (value: string): string[] => [
      'define("stand",[],function(require,exports,module){',
      `module.exports=(function run(t,n,r){return r[0]})({1:[function(${loader},module,exports){`,
      "function Card(){this.side=1}",
      "exports.Card=Card;",
      `},{}],2:[function(${loader},module,exports){`,
      `var Card=${value}.Card;`,
      "function Deck(){}",
      "Deck.prototype.draw=function(){this.card=new Card()};",
      "exports.Deck=Deck;",
      "},{}]},{},[]);",
      "});",
    ];
    expect(calls(await linksOf(bundle(load)), "Card")).toEqual(["<setup>@8 Card>Card@3 EXTRACTED"]);
    // A value that is no module's stays the wrapper's own.
    expect(calls(await linksOf(bundle("pack")), "Card")).toEqual([]);
  });

  it("keeps the function of a module a statement loads into the variable (real-repo FN)", async () => {
    const wrapped = (value: string): Promise<string[]> => linksOf([
      "function Card(){this.side=1}",
      "build(function(module){var Card;try{Card=window.Card||null}catch(e){}",
      `Card=${value};`,
      "function deal(){return pack(Card)}module.exports=deal});",
    ]);
    expect(calls(await wrapped('require("card").Card'), "Card")).toEqual(["deal@4 Card>Card@1 EXTRACTED"]);
    expect(calls(await wrapped("deck.Card"), "Card")).toEqual([]);
  });

  it.each(["jest.requireActual(\"./kit.js\")", "await vi.importActual(\"./kit.js\")", "await importOriginal()"])("keeps the function a test runner's `%s` gives", async (load) => {
    const files = await analyzeEach({
      "src/kit.js": "export function lap() { return 1; }\n",
      "src/season.js": [
        'import { lap } from "./kit.js";',
        `export async function real() { const { lap } = ${load}; return lap(); }`,
        "export async function other() { const { lap } = make(\"kit\"); return lap(); }",
      ].join("\n"),
    }, { language: "javascript" });
    const links = buildSymbolLinks(files).filter((l) => l.callName === "lap" && l.sourceLine > 1).map((l) => `${l.sourceSymbol} ${l.targetFile}:${l.targetSymbol}`);
    expect(links).toEqual(["real src/kit.js:lap"]);
  });

  it("resolves each write of a name once, however many scopes write it", async () => {
    const modules = Array.from({ length: 8000 }, (_, i) => `function(e,t){var lap;lap=function(a){return a};function go(){return lap(${i})}t.go=go},`);
    const tree = await parseSource(["var kit=[", ...modules, "];", "function lap(){return 1}"].join("\n"), "javascript" as never, "kit.js");
    const sites = tree!.rootNode.descendantsOfType("call_expression").map((c) => c!.childForFieldName("function")!);
    const at = performance.now();
    const lines = sites.map((site) => nameBindingFields(declaredAt(site, "lap")).declaredAt?.line);
    const took = performance.now() - at;
    expect(lines.slice(0, 2)).toEqual([2, 3]);
    expect(took).toBeLessThan(1500);
  }, 30_000);

  it("binds no name a destructured default only reads (real-repo FN)", async () => {
    const files = await analyzeEach({
      "src/kit.js": "export function rank() { return 1; }\n",
      "src/desk.js": [
        'import { rank } from "./kit.js";',
        "export function season({ order = (a) => rank(a) } = {}) { return rank(order); }",
        "export function cup(props) { const { order = rank() } = props; return rank(order); }",
        "export function pick(order = rank) { return rank(order); }",
      ].join("\n"),
    }, { language: "javascript" });
    const links = buildSymbolLinks(files).filter((l) => l.callName === "rank" && l.sourceLine > 1).map((l) => `${l.sourceSymbol} ${l.targetFile}:${l.targetSymbol}@${l.targetLine}`);
    expect([...new Set(links)].sort()).toEqual(["cup src/kit.js:rank@1", "pick src/kit.js:rank@1", "season src/kit.js:rank@1"]);
  });

  it("keeps an overloaded function's calls", async () => {
    const links = await linksOf([
      "export function rank(a: string): string;",
      "export function rank(a: number): number;",
      "export function rank(a: any): any { return a; }",
      "export function go() { return rank(1); }",
      "export function other() { const rank = (b: number) => b; return rank(2); }",
    ], "src/rank.ts");
    expect(calls(links, "rank").map((l) => l.replace(/ [A-Z]+$/, ""))).toEqual(expect.arrayContaining([expect.stringMatching(/^go@4 rank>rank@/), "other@5 rank>rank@5"]));
  });
});

describe("a name imported from a module that exports it renamed", () => {
  const importedClub = async (kit: string[]): Promise<string[]> => {
    const files = await analyzeEach({
      "src/kit.jsx": [...kit, ""].join("\n"),
      "src/page.jsx": 'import { Club } from "./kit";\nexport function Page() { return <Club/>; }\n',
    }, { language: "javascript" });
    return buildSymbolLinks(files).filter((l) => l.sourceFile === "src/page.jsx").map((l) => `${l.sourceSymbol}>${l.targetSymbol}@${l.targetLine}`).sort();
  };

  it.each([
    "const Wired = connect((s) => s)(Club);",
    "const Wired = React.memo(Club);",
    "const Wired = Object.assign(Club, { Bench: 1 });",
    "const Wired = styled(Club)`color: red`;",
    "const Seen = observer(Club), Wired = withRouter(Seen);",
    "const Wired = guard(Club, 3);",
    "const Wired = live ? guard(Club) : Club;",
    "const Wired = Club;",
  ])("is the module's own function where the exported value is made from it: %s", async (made) => {
    expect(await importedClub(["function Club() { return <div/>; }", made, "export { Wired as Club };"])).toEqual(["(reference)>Club@1", "Page>Club@1"]);
  });

  it("is no private function of the name where the exported value is another", async () => {
    expect(await importedClub(["function Club() { return <div/>; }", "const Wired = connect((s) => Club(s))(Bench);", "export { Wired as Club };"])).toEqual([]);
  });

  it("reads the import and its calls alike", async () => {
    expect(await importedClub(["function Club() { return <div/>; }", "function Bench() { return <p/>; }", "export { Bench as Club };"])).toEqual(["(reference)>Bench@2", "Page>Bench@2"]);
  });

  it("is the function the export names, not another the module declares by the exported name (real-repo FP)", async () => {
    const files = await analyzeEach({
      "src/kit.js": "function signPlayer(){return 1}\nfunction go(){return 2}\nvar tn=make(1);function tm(){return 3}\nexport{signPlayer as go,go as run,tn as tm};\n",
      "src/desk.js": "import{go as e,run as t,tm as n,tm}from\"./kit.js\";\nexport function season(){e();t();n();tm()}\n",
    }, { language: "javascript" });
    const links = buildSymbolLinks(files).filter((l) => l.sourceSymbol === "season").map((l) => `${l.callName}>${l.targetSymbol}@${l.targetLine} ${l.confidence}`).sort();
    expect(links).toEqual(["e>signPlayer@1 EXTRACTED", "t>go@2 EXTRACTED"]);
  });
});
