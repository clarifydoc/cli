import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { JavaScriptImportExportExtractor } from "./imports-exports.js";
import type { ExportInfo } from "../../../types/analysis.js";

async function exportsOf(src: string, lang: "typescript" | "javascript" = "typescript"): Promise<ExportInfo[]> {
  const tree = await parseSource(src, lang as any, lang === "typescript" ? "x.ts" : "x.js");
  return new JavaScriptImportExportExtractor().extractExports(tree, src);
}

const brief = (e: ExportInfo) =>
  [e.name, e.kind, e.source, e.sourceName].filter((v) => v !== undefined).join(" ");

describe("JS/TS export extraction", () => {
  it("names every binding of a const/let export, including destructuring", async () => {
    const out = await exportsOf(`
      export const a = 1, b = 2;
      export const { c, d: renamed, e = 3, ...rest } = obj;
      export const [f, , g] = arr;
      export let fn = () => 1;
    `);
    expect(out.map(brief)).toEqual([
      "a variable", "b variable",
      "c variable", "renamed variable", "e variable", "rest variable",
      "f variable", "g variable",
      "fn function",
    ]);
  });

  it("detects default from the keyword, not from a name that contains it", async () => {
    const out = await exportsOf(`
      export const defaultOptions = {};
      export function setDefault() { switch (x) { default: return 1; } }
      export default function App() {}
    `);
    expect(out.map(brief)).toEqual([
      "defaultOptions variable",
      "setDefault function",
      "default default App",
    ]);
  });

  it("records TS `export =` as the default export", async () => {
    expect((await exportsOf(`const x = 1;\nexport = x;`)).map(brief)).toEqual(["default default"]);
  });

  it("keeps the source of re-exports and leaves local export lists without one", async () => {
    const out = await exportsOf(`
      const local = 1;
      export { local };
      export { x, y as z } from "./xy";
      export * from "./everything";
      export * as ns from "./ns";
      export type { T } from "./types";
    `);
    expect(out.map(brief)).toEqual([
      "local re-export",
      "x re-export ./xy",
      "z re-export ./xy y",
      "* re-export ./everything",
      "ns re-export ./ns *",
      "T re-export ./types",
    ]);
  });

  it("names a renamed local export by what it exports, a reserved word included", async () => {
    const out = await exportsOf(`
      const del = 1, get = 2;
      export { del as delete, get as fetchOne };
    `, "javascript");
    expect(out.map(brief)).toEqual(["delete re-export del", "fetchOne re-export get"]);
  });

  it("covers declaration kinds, ambient declarations and plain JS", async () => {
    const ts = await exportsOf(`
      export abstract class Base {}
      export interface Props {}
      export type Id = string;
      export enum Color { Red }
      export declare function ext(): void;
      export async function* gen() {}
    `);
    expect(ts.map(brief)).toEqual([
      "Base class", "Props interface", "Id type", "Color enum", "ext function", "gen function",
    ]);
    const js = await exportsOf(`export const h = function () {};\nexport * from "./more.js";`, "javascript");
    expect(js.map(brief)).toEqual(["h function", "* re-export ./more.js"]);
  });
});

describe("JS/TS import aliases", () => {
  it("lists the local name and maps it to the export it binds", async () => {
    const src = `import { addPlayersToSquad as signPlayers, getSquad } from '@league/sdk';`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const [imp] = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imp).toMatchObject({ specifiers: ["signPlayers", "getSquad"], aliases: { signPlayers: "addPlayersToSquad" } });
  });
});

describe("JS/TS dynamic imports", () => {
  it("marks an import() as dynamic, a static import not", async () => {
    const src = `import { Router } from "./router";\nconst routes = [{ path: "/squad", component: () => import("./SquadPage.vue") }];`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const imports = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imports.map((i) => [i.source, i.dynamic ?? false])).toEqual([["./router", false], ["./SquadPage.vue", true]]);
  });

  it("binds a lazily loaded module's default export to its variable", async () => {
    const src = `const ClubPage = lazy(() => import("./pages/ClubPage"));
const Garage = React.lazy(async () => { return import("./pages/Garage"); });
const Squad = defineAsyncComponent(() => import("./Squad.vue"));
const Table = lazy(() => import("./pages/Table").then((m) => ({ default: m.LeagueTable })));
const loaded = memoize(() => import("./pages/League"));
routes.push({ component: () => import("./pages/Match") });`;
    const tree = await parseSource(src, "typescript" as any, "x.tsx");
    const imports = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imports.map((i) => [i.source, i.specifiers, i.isDefault])).toEqual([
      ["./pages/ClubPage", ["ClubPage"], true],
      ["./pages/Garage", ["Garage"], true],
      ["./Squad.vue", ["Squad"], true],
      ["./pages/Table", ["Table"], true],
      ["./pages/League", [], false],
      ["./pages/Match", [], false],
    ]);
  });
});

describe("JS/TS async wrapper as the default export", () => {
  it("binds the loaded module under a derived name and names it the default's source", async () => {
    for (const src of [
      `export default defineAsyncComponent(() => import("./ClubCard.vue"));`,
      `export default createAsyncComponent(() => import("./ClubCard.vue"));`,
      `export default lazy(() => import("./ClubCard.vue").then((m) => ({ default: m.Club })));`,
    ]) {
      const tree = await parseSource(src, "typescript" as any, "x.ts");
      const x = new JavaScriptImportExportExtractor();
      expect(x.extractImports(tree, src).map((i) => [i.source, i.specifiers, i.isDefault])).toEqual([["./ClubCard.vue", ["ClubCard"], true]]);
      expect(x.extractExports(tree, src)).toMatchObject([{ name: "default", kind: "default", sourceName: "ClubCard" }]);
    }
  });

  it("leaves a default export of any other call alone", async () => {
    const src = `export default memoize(() => import("./ClubCard.vue"));`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const x = new JavaScriptImportExportExtractor();
    expect(x.extractImports(tree, src).map((i) => [i.specifiers, i.isDefault])).toEqual([[[], false]]);
    expect(x.extractExports(tree, src)[0]?.sourceName).toBeUndefined();
  });
});

describe("JS/TS nested require()", () => {
  const importsOf = async (src: string) => {
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    return new JavaScriptImportExportExtractor().extractImports(tree, src).map((i) => [i.source, i.line, i.dynamic ?? false]);
  };

  it("reads a require under a condition as a load-time import, one inside a function as dynamic", async () => {
    const src = [
      `import { parentPort } from "worker_threads";`,
      `require("./engine");`,
      `const wheel = require("./wheel");`,
      `if (parentPort) require("./garageWorker");`,
      `function fit() { require("./mirror"); }`,
      `require("./seat").adjust();`,
    ].join("\n");
    expect(await importsOf(src)).toEqual([
      ["worker_threads", 1, false],
      ["./engine", 2, false],
      ["./wheel", 3, false],
      ["./garageWorker", 4, false],
      ["./mirror", 5, true],
      ["./seat", 6, false],
    ]);
  });

  it("records a module once, and a load-time require of a module a function also requires", async () => {
    const src = [
      `const { a,`,
      `  b } = require("./clubs");`,
      `const lazy = () => require("./players");`,
      `if (x) { require("./players"); }`,
      `function again() { require("./clubs"); require("./players"); }`,
    ].join("\n");
    expect(await importsOf(src)).toEqual([
      ["./clubs", 1, false],
      ["./players", 3, true],
      ["./players", 4, false],
    ]);
  });
});

describe("require() is a CommonJS load", () => {
  it("is marked, an import statement and import() are not", async () => {
    const src = [
      `import { kickOff } from "@league/kit";`,
      `const { leagueTable } = require("@league/kit/standings");`,
      `require("@league/kit/rules");`,
      `if (live) require("./scoreboard");`,
      `const lazy = () => import("./replay");`,
    ].join("\n");
    const tree = await parseSource(src, "javascript" as any, "x.js");
    const imports = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imports.map((i) => [i.source, i.commonJs ?? false])).toEqual([
      ["@league/kit", false],
      ["@league/kit/standings", true],
      ["@league/kit/rules", true],
      ["./replay", false],
      ["./scoreboard", true],
    ]);
  });
});

describe("JS/TS require of a member", () => {
  it("binds a member read off a require like a named import, renamed or not", async () => {
    const src = [
      `const relegate = require("./clubs").relegateClub;`,
      `const promoteClub = require("./clubs").promoteClub;`,
      `const Garage = require("./garage").default;`,
    ].join("\n");
    const tree = await parseSource(src, "javascript" as any, "season.js");
    const imports = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imports.map((i) => ({ source: i.source, specifiers: i.specifiers, isDefault: i.isDefault, aliases: i.aliases }))).toEqual([
      { source: "./clubs", specifiers: ["relegate"], isDefault: false, aliases: { relegate: "relegateClub" } },
      { source: "./clubs", specifiers: ["promoteClub"], isDefault: false, aliases: undefined },
      { source: "./garage", specifiers: ["Garage"], isDefault: true, aliases: undefined },
    ]);
  });
});

describe("CommonJS module shapes", () => {
  it("records `module.exports = <named function | name>` as the module's default", async () => {
    expect((await exportsOf(`module.exports = function kickoff(team) { return team; };`, "javascript")).map(brief)).toEqual(["default default kickoff"]);
    expect((await exportsOf(`function whistle() {}\nmodule.exports = whistle;`, "javascript")).map(brief)).toEqual(["default default whistle"]);
    // A function without a name is the default all the same, as `export default async () => …` is; an object of members names no single definition.
    expect((await exportsOf(`module.exports = async (req, res) => {};`, "javascript")).map(brief)).toEqual(["default default"]);
    expect((await exportsOf(`exports = module.exports = function () {};`, "javascript")).map(brief)).toEqual(["default default"]);
    expect((await exportsOf(`module.exports = withAuth(async (req, res) => {});`, "javascript")).map(brief)).toEqual(["default default"]);
    expect(await exportsOf(`module.exports = { whistle };\nexports.x = 1;`, "javascript")).toEqual([]);
    expect(await exportsOf(`module.exports = buildLeague({ clubs: 20 });`, "javascript")).toEqual([]);
  });

  it("states `exports.build = build` over a required name as a source-less re-export", async () => {
    const src = `const { build } = require("./thing");\nconst maker = require("./maker");\nexports.build = build;\nexports.forge = maker;\nexports.park = () => {};\n`;
    expect((await exportsOf(src, "javascript")).map(brief)).toEqual(["build re-export", "forge re-export maker"]);
    // A local declaration is no barrel entry; ESM barrels stay on their own path.
    expect(await exportsOf(`function build() {}\nexports.build = build;`, "javascript")).toEqual([]);
  });

  it("states what is exported under a private function's name when it is another value", async () => {
    const src = (value: string): string => `const chain = require("./chain");\nfunction begin() {}\nconst wired = forge(chain);\nconst guarded = guard(begin);\nmodule.exports = { begin: ${value} };\n`;
    const rows = async (value: string): Promise<string[]> => (await exportsOf(src(value), "javascript")).map(brief);
    expect(await rows("chain.beginChain")).toEqual(["begin re-export chain.beginChain"]);
    expect(await rows("wired")).toEqual(["begin re-export wired"]);
    // Made from the function itself, or read in a way that says nothing: no statement.
    expect(await rows("guarded")).toEqual([]);
    expect(await rows("pick(begin)")).toEqual([]);
  });

  it("states no other value where the exported one may be made from the private function", async () => {
    const rows = async (made: string, end: string): Promise<string[]> =>
      (await exportsOf(`function begin() {}\nconst made = ${made};\n${end}\n`, "javascript")).filter((e) => e.sourceName).map(brief);
    for (const end of ["module.exports = { begin: made };", "export { made as begin };"]) {
      for (const made of ["begin.bind(null)", "wrap(10, () => begin())", "new Proxy(begin, {})", "early || begin", "compose([begin, whistle])", "guard({ run: begin })", "guard({ begin })"]) {
        expect(await rows(made, end), `${made} ${end}`).toEqual([]);
      }
      // A function of its own that only calls it, and what the name's own call answers.
      for (const made of ["lazy(() => load().then((begin) => begin.view), 1)", "debounce(() => begin(), 10)", "forge(async () => begin())", "() => begin()", "begin(1)"]) {
        expect(await rows(made, end), `${made} ${end}`).toEqual(["begin re-export made"]);
      }
    }
  });

  it("binds a variable a require is assigned to, unless something else is assigned to it too", async () => {
    const bound = async (src: string): Promise<string[]> => {
      const tree = await parseSource(src, "javascript" as any, "x.js");
      return new JavaScriptImportExportExtractor().extractImports(tree, src).flatMap((i) => i.specifiers.map((s) => `${s}<-${i.source}${i.isDefault ? "" : ` {${i.aliases?.[s] ?? s}}`}`)).sort();
    };
    expect(await bound(`let chain;\nchain = require("./chain");\n`)).toEqual(["chain<-./chain"]);
    expect(await bound(`let chain = null;\nfunction load() { if (!chain) chain = require("./chain"); return chain; }\n`)).toEqual(["chain<-./chain"]);
    expect(await bound(`let kickOff, start;\ntry { ({ kickOff, begin: start } = require("./match")); } catch (e) {}\n`)).toEqual(["kickOff<-./match {kickOff}", "start<-./match {begin}"]);
    // Two modules, another value, a value handed in, a nearer variable: undecided.
    expect(await bound(`let m;\nif (x) { m = require("./match"); } else { m = require("./training"); }\n`)).toEqual([]);
    expect(await bound(`let m;\nm = require("./match");\nfunction set(x) { m = x; }\n`)).toEqual([]);
    expect(await bound(`let m;\nm = require("./match");\n[m] = [1];\n`)).toEqual([]);
    expect(await bound(`let m = make();\nm = require("./match");\n`)).toEqual([]);
    expect(await bound(`let m;\nfunction load(m) { m = require("./match"); }\n`)).toEqual([]);
    // The row binds the name in the whole file, so a function that has its own `m` leaves it undecided too.
    expect(await bound(`let m;\nm = require("./match");\nfunction play(m) { return m.kickOff(); }\n`)).toEqual([]);
    expect(await bound(`let m;\nm = require("./match");\nfunction play() { const { m } = club; return m(); }\n`)).toEqual([]);
  });

  it("keeps which member a renamed destructured require binds", async () => {
    const src = `const { getClub: fetchClub, listClubs } = require("./api");`;
    const tree = await parseSource(src, "javascript" as any, "x.js");
    const [imp] = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(imp!.specifiers).toEqual(["fetchClub", "listClubs"]);
    expect(imp!.aliases).toEqual({ fetchClub: "getClub" });
  });
});

describe("JS dynamic imports bind the names they hand out", () => {
  const imports = async (src: string) => {
    const tree = await parseSource(src, "javascript" as any, "x.js");
    return new JavaScriptImportExportExtractor().extractImports(tree, src);
  };
  it("destructured await, .then callback pattern, whole module", async () => {
    const out = await imports(`
      async function a() { const { relegate: rel, promote } = await import('./rules'); }
      function b() { import('./rules').then(({ promote }) => promote(3)); }
      async function c() { const m = await import('./rules'); }`);
    expect(out.map((i) => [i.specifiers, i.aliases ?? null, i.isNamespace])).toEqual([
      [["rel", "promote"], { rel: "relegate" }, false],
      [["promote"], null, false],
      [["m"], null, true],
    ]);
  });
});

describe("TypeScript import spellings", () => {
  it("reads `import x = require()` and `/// <reference path>` as imports", async () => {
    const src = `/// <reference path="./lib/types.ts" />
import club = require("./lib/club");
import { a } from "./b";`;
    const tree = await parseSource(src, "typescript" as any, "x.ts");
    const out = new JavaScriptImportExportExtractor().extractImports(tree, src);
    expect(out.map((i) => [i.source, i.specifiers, i.isDefault])).toEqual([
      ["./lib/club", ["club"], true], ["./b", ["a"], false], ["./lib/types.ts", [], false],
    ]);
  });
});

describe("a default export wrapped by a component wrapper names the component", () => {
  const defaultOf = async (body: string) => (await exportsOf(`function Scoreboard() {}\n${body}`)).find((e) => e.name === "default")?.sourceName;

  it.each([
    ["export default (memo(Scoreboard));"],
    ["export default memo(Scoreboard) as typeof Scoreboard;"],
    ["export default memo(Scoreboard) satisfies Fc;"],
    ["export default memo(Scoreboard)!;"],
    ["export default memo(forwardRef(Scoreboard));"],
    ["export default withRouter(Scoreboard);"],
    ["export default connect(mapState)(Scoreboard);"],
    ["export default compose(a, b)(Scoreboard);"],
    ["export default inject('store')(observer(Scoreboard));"],
    ["export default connect(m, d)(withRouter(Scoreboard));"],
    ["export default <Fc>Scoreboard;"],
    ["export default <Fc>memo(Scoreboard);"],
    ["export default Scoreboard as unknown as Fc;"],
    ["const Wrapped = memo(Scoreboard); export default Wrapped;"],
    ["const Wrapped = memo(Scoreboard); export { Wrapped as default };"],
    ["const Wrapped = memo(Scoreboard); export default memo(Wrapped);"],
    ["const Wrapped = connect(m)(Scoreboard); export default Wrapped;"],
  ])("%s", async (body) => {
    expect(await defaultOf(body)).toBe("Scoreboard");
  });

  it("keeps a wrapper of no known kind, a lookalike name and a rebound alias on the default", async () => {
    expect(await defaultOf("export default createRenderer(Scoreboard);")).toBeUndefined();
    expect(await defaultOf("export default withdraw(Scoreboard);")).toBeUndefined();
    expect(await defaultOf("export default styled(Scoreboard)`x`;")).toBeUndefined();
    // A factory never applied, and an operand that is no component.
    expect(await defaultOf("export default connect(mapState, mapDispatch);")).toBeUndefined();
    expect(await defaultOf("export default compose(withA, withB);")).toBeUndefined();
    expect(await defaultOf("export default inject('store');")).toBeUndefined();
    expect(await defaultOf("export default withStyles(styles);")).toBeUndefined();
    expect(await defaultOf("export default connect(mapState)(fetchClubs);")).toBeUndefined();
    expect(await defaultOf("export default compose(a)(fetchClubs);")).toBeUndefined();
    expect(await defaultOf("let Wrapped = memo(Scoreboard); Wrapped = other(Scoreboard); export default Wrapped;")).toBe("Wrapped");
  });
});
