/** Names that stand in a circle, hold one another or are very many: a file of them is read to its end, and not slower than it is long. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeFileOutcome } from "../../../core/file-analyzer.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import { getLanguageForFile } from "../../../parsers/language-map.js";
import type { FileAnalysis, TemplateComponentNode } from "../../../types/analysis.js";
import { loadAllPlugins } from "../../registry.js";
import { componentSubscriptions } from "./component-subscriptions.js";
import { objectTypesOf } from "./destructured-params.js";
import { libraryObjectAt } from "./library-callbacks.js";

async function read(path: string, lines: readonly string[]): Promise<FileAnalysis> {
  vi.stubEnv("CLARIFYDOC_ENGINE", "ts");
  await loadAllPlugins();
  const outcome = await analyzeFileOutcome({
    file: { absolutePath: `/league/${path}`, relativePath: path, language: getLanguageForFile(path)! },
    frameworkIds: [], projectId: "league", outputOpts: { outputDir: "/league/none", pretty: false }, verbose: false, projectRoot: "/league", deferWrite: true, testDirectories: [],
    tsconfigAliases: new Map(), sourceText: `${lines.join("\n")}\n`,
  });
  if (!outcome || "skipped" in outcome || !outcome.analysis) throw new Error(`${path} is not read`);
  return outcome.analysis;
}

const many = (count: number, line: (at: number) => string): string[] => Array.from({ length: count }, (_, at) => line(at));
const text = (lines: readonly string[]) => lines.join("\n");

afterEach(() => vi.unstubAllEnvs());

describe("types that name each other", () => {
  const page = (...script: string[]) => read("pages/Club.vue", ['<template><ClubCard :club="club" :fan="fan" /></template>', '<script setup lang="ts">', ...script, "</script>"]);
  const props = ({ propBindings }: FileAnalysis) => propBindings?.map(({ prop, origin }) => `${prop} ${origin?.kind}`);

  it("give the properties of a component where two stand for one another", async () => {
    expect(props(await page("type Home = Away & Kit;", "type Away = Home;", "defineProps<Home>();"))).toBeUndefined();
    expect(props(await page("type Home = Away;", "type Away = Home;", "interface Away { club: string }", "defineProps<Home>();"))).toEqual(["club prop"]);
  });

  it("give the types of what a parameter takes apart, each once for all the ways that lead to it", async () => {
    const levels = many(40, (at) => `interface Home${at + 1} extends Home${at}, Away${at} {}\ninterface Away${at + 1} extends Home${at}, Away${at} {}`);
    const types = objectTypesOf((await parseSource(text(["interface Home0 { club: Club }", "interface Away0 { kit: Kit; club: Cup }", ...levels]), "typescript", "a.ts")).rootNode);
    expect([types.get("Home40")?.get("club"), types.get("Home40")?.get("kit"), types.get("Home40")?.has("car")]).toEqual(["Cup", "Kit", false]);
  });

  it("give them through a long chain too", async () => {
    const chain = many(4_000, (at) => `interface Car${at + 1} extends Car${at} { part${at}: Part${at} }`);
    const types = objectTypesOf((await parseSource(text(["interface Car0 { club: Club }", ...chain]), "typescript", "a.ts")).rootNode);
    expect([types.get("Car4000")?.get("club"), types.get("Car4000")?.get("part3999"), types.get("Car1")?.get("part1")]).toEqual(["Club", "Part3999", undefined]);
  });

  it("are not walked for a class in which nothing waits for its type", async () => {
    const chain = many(4_000, (at) => `interface Car${at + 1} extends Car${at} { part${at}: Part }`);
    const { functions } = await read("cars.ts", ["interface Car0 { garage: Garage }", ...chain, "export function wash({ garage }: Car4000) { garage.find(1); }"]);
    expect(functions[0]!.calls.map(({ name }) => name)).toEqual(["garage.find"]);
  });
});

describe("the state of a store", () => {
  /** What each call of `go` dispatches. */
  const keys = async (lines: readonly string[]) => (await read("club.js", lines)).functions.find(({ name }) => name === "go")!.calls.map(({ key }) => key);

  it("is given values by one $patch in another", async () => {
    const { storeWatch } = await read("club.js", ["export const useClubStore = defineStore('club', { actions: { go() {", ...many(40, (at) => `this.$patch((home${at}) => {`), "home0.page = 1; this.rows = [];", ...many(40, () => "});"), "} } });"]);
    expect(storeWatch?.writes?.map(({ path }) => path)).toEqual(["page", "rows"]);
  });

  it("is read through a long chain of computed values", async () => {
    const chain = many(4_000, (at) => `const size${at} = computed(() => ${at < 3_999 ? `size${at + 1}` : "page"}.value);`);
    const { storeWatch } = await read("club.ts", ["export const useClubStore = defineStore('club', () => {", "const page = ref(1);", ...chain, "function go() { page.value = 2 }", "return { page, size0, go };", "});"]);
    expect(storeWatch?.derived).toEqual([{ store: "ClubStore", member: "size0", reads: ["page"] }]);
  });

  it("is dispatched to by names that maps in maps hold", async () => {
    const maps = many(4, (level) => `const map${level} = { ${many(60, (at) => `k${at}: ${level ? `map${level - 1}[kit]` : `'club/load'`}`).join(", ")} };`);
    expect(await keys([...maps, "function go() { dispatch(map1[kit]); dispatch(map3[kit]); dispatch(map0.k3); }"])).toEqual([undefined, "club/load"]);
  });

  it("is dispatched to by many names that are put together", async () => {
    const lines = many(12_000, () => "kit = 'wash';\ndispatch('club/' + kit);");
    const told = await keys(["function go() {", "let kit = 'fold', side = 'home';", ...lines, "side = 'away';", "dispatch('club/' + side);", "}"]);
    expect([told.length, told.at(-1)]).toEqual([2, "club/home|club/away"]);
  });

  it("is dispatched to by no name that is longer than 16 MB", async () => {
    const name = async (length: number) => {
      const short = "a".repeat(length / 256 / 128);
      const told = await keys([
        `const kit = '${short}', cup = \`${"${kit}".repeat(128)}\`, end = 'b';`,
        `function go() { dispatch(\`${"${cup}".repeat(256)}\`); dispatch(\`${"${cup}".repeat(256)}\${end}\`); }`,
      ]);
      return told.map((key) => key?.length);
    };
    expect(await name(2 ** 24 - 2 ** 15)).toEqual([2 ** 24 - 2 ** 15, 2 ** 24 - 2 ** 15 + 1]);
    expect(await name(2 ** 24)).toEqual([2 ** 24, undefined]);
    expect(await name(2 ** 25)).toEqual([undefined]);
  });
});

describe("what runs when a value changes", () => {
  it("is found through a long chain of computed values of a component", async () => {
    const chain = many(4_000, (at) => `size${at}() { return this.${at < 3_999 ? `size${at + 1}` : "page"} },`);
    const { reactiveCells } = await read("Club.vue", ["<script>", "export default { data() { return { page: 1 } }, computed: {", ...chain, "}, watch: { size0() { this.load() } }, methods: { load() {}, go() { this.page = 2 } } }", "</script>"]);
    expect([reactiveCells?.writes.map(({ cell }) => cell), reactiveCells?.triggers[0]?.cells.length]).toEqual([["2:page"], 2]);
  });

  it("is found among many states and effects", async () => {
    const hooks = many(1_500, (at) => `const [page${at}, setPage${at}] = useState(0); const size${at} = useMemo(() => page${at}, [page${at}, size${at - 1}]);\nuseEffect(load, [size${at}]); setPage${at}(1);`);
    const { reactiveCells } = await read("Club.tsx", ["import { useEffect, useMemo, useState } from 'react';", "export function Club() {", "function load() {}", ...hooks, "return <p/>;", "}"]);
    expect([reactiveCells?.writes.length, reactiveCells?.triggers.map(({ cells }) => cells.length)]).toEqual([1_500, many(1_500, (at) => String(2 * at + 2)).map(Number)]);
  });
});

describe("what many names stand for", () => {
  it("is found for each of many names that a markup hands on", async () => {
    const source = text(["function Club() {", ...many(500, (at) => `const kit${at} = ${at};`), "return <p/>; }"]);
    const site = (await parseSource(source, "typescript", "a.tsx")).rootNode.descendantsOfType("jsx_self_closing_element")[0]!;
    const asked = vi.spyOn(Object.getPrototypeOf(site), "childForFieldName");
    for (let at = 0; at < 500; at++) expect(libraryObjectAt(site, `kit${at}`, () => null, () => false)).toBeNull();
    expect(asked.mock.calls.length).toBeLessThan(5_000);
    asked.mockRestore();
  });

  it("is found for each of many dialogs that are opened", async () => {
    const source = text(["class Club { go() {", ...many(4_000, (at) => `const kit${at} = this.dialogs.open(Kit${at});\nkit${at}.closed.subscribe(() => 1);`), "} }"]);
    const found = componentSubscriptions(await parseSource(source, "typescript", "a.ts"), source);
    expect([found.length, found.at(-1)?.component]).toEqual([4_000, "Kit3999"]);
  });
});

describe("the components of a template", () => {
  const shape = (tree: TemplateComponentNode[]): [number, number] => {
    let depth = 0;
    for (; tree[0]!.children.length > 0; tree = tree[0]!.children) depth++;
    return [depth, tree.length];
  };

  it("hold one another ninety deep, and the last of them all that is deeper", async () => {
    const { templateTree, subComponents } = await read("Club.vue", ["<template>", "<ClubCard>".repeat(20_000), "</ClubCard>".repeat(20_000), "<KitCard/>", "</template>"]);
    expect(shape(templateTree!)).toEqual([90, 19_910]);
    expect([templateTree, subComponents].map((list) => list!.map(({ name }) => name))).toEqual([["ClubCard", "KitCard"], ["ClubCard", "KitCard"]]);
  });

  it("do so in JSX", async () => {
    const { templateTree } = await read("Club.tsx", ["export const Club = () =>", "<ClubCard>".repeat(300), "</ClubCard>".repeat(300), ";"]);
    expect(shape(templateTree!)).toEqual([90, 210]);
  });
});
