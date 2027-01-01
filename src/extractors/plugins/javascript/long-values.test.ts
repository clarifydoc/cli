import { describe, expect, it } from "vitest";
import type { Node, Tree } from "web-tree-sitter";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import type { ParamInfo } from "../../../types/analysis.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import { findBodyNode, makeEndRowMemo } from "../../../core/complexity-analyzer.js";
import { boundIdentifiers } from "../shared/handler-taint.js";
import { JavaScriptDataSourceExtractor } from "./data-sources.js";
import { JavaScriptImportExportExtractor, markUnusedBindings } from "./imports-exports.js";
import { isMemberLoaderBody, moduleLoaders } from "./loaded-members.js";
import { namesFunction } from "./member-values.js";
import { extractPathArgCalls } from "./path-arg-calls.js";
import { reactiveCellsOf } from "./reactive-cells.js";
import { responsesOf } from "./responses.js";
import { withStoreWatchers } from "./store-reads.js";
import { renderUrlExpr } from "./url-expr.js";
import { astToValueExpr } from "./value-capture.js";

const many = (count: number, part: (i: number) => string): string => Array.from({ length: count }, (_, i) => part(i)).join("\n");

/** Values of many parts. In the tree, each is as deep as it is long. */
const longValues = (parts: number): Record<string, string> => ({
  sum: "'/clubs'" + many(parts, (i) => ` + b${i}`),
  choice: many(parts, (i) => `c${i} ? '/clubs/${i}' : `) + "'/clubs'",
  either: many(parts, (i) => `c${i} || `) + "'/clubs'",
});

const parse = (src: string): Promise<Tree> => parseSource(src, "typescript" as never, "club.ts");
const valueOf = (tree: Tree): Node => tree.rootNode.descendantsOfType("variable_declarator")[0]!.childForFieldName("value")!;

describe.each(Object.entries(longValues(20_000)))("a value of 20,000 parts (%s) is read to its end", (kind, value) => {
  it("by itself", async () => {
    const written = valueOf(await parse(`const clubUrl = ${value};`));
    expect(astToValueExpr(written).kind).toBe(kind === "sum" ? "concat" : "opaque");
    expect(renderUrlExpr(written)?.startsWith("/clubs${b0}") ?? null).toBe(kind === "choice" ? null : kind === "sum");
  });

  it("as the argument of a call", async () => {
    const src = `function kick() {\n  const url = ${value};\n  send(url, ${value});\n  send('/a', ${value});\n}`;
    expect(extractPathArgCalls(await parse(src), src).map((call) => call.args[0])).toContain("/a");
  });

  it("as what a handler answers", async () => {
    const tree = await parse(`function show(req, res) { k(${value}); res.json({ id: 1 }); }`);
    const params = [{ name: "req" }, { name: "res" }] as ParamInfo[];
    expect(responsesOf(params, tree.rootNode.descendantsOfType("statement_block")[0]!)).toEqual([{ status: null, keys: ["id"] }]);
  });

  it("beside modules that are loaded in place", async () => {
    const src = `const load = () => import('./club');\nkick(${value});\nimport('./car');`;
    const tree = await parse(src);
    expect([...moduleLoaders(tree.rootNode)]).toEqual([["load", "./club"]]);
    expect(new JavaScriptImportExportExtractor().extractImports(tree, src).map((i) => i.source)).toEqual(["./club", "./car"]);
  });

  it("in the body of a function", async () => {
    const src = `function kick(c) {\n  const url = ${value};\n  send(url);\n}`;
    const tree = await parse(src);
    expect(findBodyNode(tree.rootNode, 1, tree.rootNode.endPosition.row + 1, makeEndRowMemo())?.type).toBe("program");
    expect(findBodyNode(tree.rootNode, 2, 2, makeEndRowMemo())?.type).toBe("const");
    expect(boundIdentifiers(tree.rootNode.descendantsOfType("variable_declarator")[0]!.childForFieldName("value"))).toHaveLength(20_000);
  });
});

it("a URL of many choices is read to its end", async () => {
  const value = longValues(2_500).choice;
  const src = `function load() {\n  const url = ${value};\n  fetch(url);\n  axios.get(${value});\n  axios({ url: ${value} });\n}`;
  const calls = new JavaScriptDataSourceExtractor().extract(await parse(src), src).filter((source) => source.kind === "api-call");
  expect(calls.map((call) => call.target?.slice(0, 8))).toEqual(["/clubs/0", "/clubs/0"]);
});

it.each(Object.entries(longValues(7_000)))("what a watcher reads beside a %s of many parts is read to its end", async (_, value) => {
  const src = `import { ref, watch } from 'vue';\nconst club = ref(1);\nwatch(() => [${value}, club.value], () => load());\nclub.value = 2;`;
  const tree = await parse(src);
  const cells = withStoreWatchers(tree, reactiveCellsOf(tree), src);
  expect([cells.triggers.length, cells.writes.length]).toEqual([1, 1]);
});

describe("a file of many names is read once for all of them", () => {
  const COUNT = 20_000;

  it("for the imports that nothing mentions", () => {
    const info = { source: "./clubs", unused: undefined as string[] | undefined };
    const names = Array.from({ length: 3 * COUNT }, (_, i) => `club${i}`);
    markUnusedBindings(`${names.slice(1).join(";\n")};x.club0;`, [{ info, names, text: "import", row: 0 }] as never);
    expect(info.unused).toEqual(["club0"]);
  });

  it("for the modules it loads and awaits", async () => {
    const tree = await parse(many(COUNT, (i) => `const load${i} = () => import('./club${i}');`) + "\nasync function f() {\n" + many(COUNT - 1, (i) => `(await load${i}()).play();`) + "\n}");
    const loaded = tree.rootNode.descendantsOfType("call_expression").filter((call) => call.childForFieldName("function")?.type === "import");
    expect(loaded.filter((call) => !isMemberLoaderBody(call))).toEqual([loaded.at(-1)]);
  });

  it("for the functions a value can name", async () => {
    const tree = await parse(many(COUNT, (i) => `function play${i}() {}`) + "\n" + many(COUNT, (i) => `const kick${i} = () => play${i}();`) + "\nconst ball = 1;");
    const names = tree.rootNode.descendantsOfType("call_expression").map((call) => call.childForFieldName("function")!);
    expect(names.every((name) => namesFunction(name, name.text))).toBe(true);
    expect(namesFunction(names[0]!, "ball")).toBe(false);
  });
});
