import { mkdtempSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { analyzeFile } from "../../../core/file-analyzer.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { EXTENSION_TO_LANGUAGE, loadAllPlugins } from "../../registry.js";
import { documentLines, MAX_READ_LINE, splitLines } from "../../shared/source-lines.js";
import { parseSpecDocument, type SpecNode } from "../../shared/spec-document.js";
import { extractAsyncApi } from "./asyncapi.js";

let root = "";
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "clarifydoc-one-line-"));
  await loadAllPlugins();
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function read(name: string, text: string): Promise<FileAnalysis> {
  const absolutePath = join(root, name);
  writeFileSync(absolutePath, text);
  const language = EXTENSION_TO_LANGUAGE[name.slice(name.lastIndexOf("."))]!;
  const outcome = await analyzeFile({ file: { absolutePath, relativePath: name, language }, frameworkIds: [], projectId: "root", outputOpts: { outputDir: root, pretty: false }, verbose: false, projectRoot: root, tsconfigAliases: new Map(), deferWrite: true });
  return JSON.parse(new TextDecoder().decode(outcome!.json)) as FileAnalysis;
}

/** A description of so many clubs, each with a route and a schema. */
function league(clubs: number): object {
  const each = Array.from({ length: clubs }, (_, n) => n);
  return {
    openapi: "3.0.0",
    paths: Object.fromEntries(each.map((n) => [`/clubs/${n}/{id}`, {
      get: { operationId: `club${n}`, parameters: [{ name: "id", in: "path", schema: { type: "integer" } }] },
      post: { operationId: `sign${n}`, requestBody: { content: { "application/json": { schema: { $ref: `#/components/schemas/Club${n}` } } } } },
    }])),
    components: { schemas: Object.fromEntries(each.map((n) => [`Club${n}`, { type: "object", properties: { rival: { $ref: `#/components/schemas/Club${(n + 1) % clubs}` } } }])) },
  };
}

/** What was read, with every line taken for the first. */
const onLineOne = (analysis: FileAnalysis): string =>
  JSON.stringify([analysis.routes, analysis.classes, analysis.entityRelations], (key, value: unknown) => (key === "line" || key === "endLine" ? 1 : value));

describe("a document that a tool wrote on one line", () => {
  it("gives what it gives with line breaks", async () => {
    const document = league(500);
    const line = JSON.stringify(document);
    expect(line.length).toBeGreaterThan(MAX_READ_LINE);
    const one = await read("league.json", line);
    expect(one.routes).toHaveLength(1000);
    expect(one.routes.every((route) => route.line === 1)).toBe(true);
    expect(one.classes).toHaveLength(500);
    expect(onLineOne(one)).toBe(onLineOne(await read("league-lines.json", JSON.stringify(document, null, 2))));
  });

  it("gives the channels of a message bus", async () => {
    const channels = Object.fromEntries(Array.from({ length: 2000 }, (_, n) => [`match.${n}.finished`, { subscribe: { message: { name: `Finished${n}` } } }]));
    expect((await read("bus.json", JSON.stringify({ asyncapi: "2.6.0", channels }))).busContracts).toHaveLength(2000);
  });

  it("is read in seconds where it has some megabytes", async () => {
    const text = JSON.stringify(league(18_000));
    expect(text.length).toBeGreaterThan(5_000_000);
    const begun = Date.now();
    expect((await read("large.json", text)).routes).toHaveLength(36_000);
    expect(Date.now() - begun).toBeLessThan(20_000);
  }, 60_000);

  it("takes a text longer than a line may be for none", async () => {
    const long = "{".repeat(MAX_READ_LINE * 20);
    const begun = Date.now();
    const { routes } = await read("long.json", JSON.stringify({ openapi: "3.0.0", servers: [{ url: long }], paths: { "/clubs": { get: { operationId: "clubs", description: long } }, [`/${long}`]: { get: {} } } }));
    expect(routes.map((route) => [route.path, route.handler])).toEqual([["/clubs", "clubs"]]);
    expect(Date.now() - begun).toBeLessThan(5_000);
  });

  it("leaves a long line of any other text blank", async () => {
    const script = `function kickOff() {}${" kickOff();".repeat(MAX_READ_LINE / 10)}`;
    expect(splitLines(script)).toEqual([""]);
    expect(documentLines(script)).toEqual([""]);
    expect(documentLines(`openapi: 3.0.0\nexample: ${"a".repeat(MAX_READ_LINE)}\npaths: {}`)).toEqual(["openapi: 3.0.0", "", "paths: {}"]);
    expect(documentLines(`{ "a":${" ".repeat(1000)}1 }`)).toEqual(splitLines(`{ "a":${" ".repeat(1000)}1 }`));
  });
});

describe("the line of a key in JSON", () => {
  const lines = (node: SpecNode): unknown => (node.children.size ? [node.line, Object.fromEntries([...node.children].map(([key, child]) => [key, lines(child)]))] : node.line);
  const of = (text: string): unknown => lines(parseSpecDocument(text.split("\n")));

  it("is the first one from its parent's on that holds the key in quotes", () => {
    expect(of('{ "a": "c",\n"b": { "c": 1,\n"a": 2 }, "c": 3, "": {\n"a": 4 } }')).toEqual([1, { a: 1, b: [2, { c: 2, a: 3 }], c: 1, "": [1, { a: 1 }] }]);
    expect(of('{\n"\\u0061": 1,\n"b\\":": 2,\n"b":"a" }')).toEqual([1, { a: 4, 'b":': 4, b: 4 }]);
  });
});

describe("a reference with a % that begins no letter", () => {
  const bus = (ref: string): string => `asyncapi: 2.6.0
channels:
  match.finished:
    subscribe:
      message:
        $ref: "#/components/messages/${ref}"
  match.started:
    subscribe:
      message:
        $ref: "#/components/messages/Started"
components:
  messages:
    Started:
      name: MatchStarted
    "Goal{id}":
      name: GoalScored
    "%zz":
      name: Odd
`;
  const messages = (ref: string): unknown[] => extractAsyncApi(bus(ref).split("\n")).dataSources.map((row) => [row.target, row.entity]);

  it("costs that reference and no more", async () => {
    expect(messages("Lost%2")).toEqual([["match.finished", "Lost%2"], ["match.started", "MatchStarted"]]);
    expect((await read("bus.yaml", bus("Lost%2"))).busContracts).toHaveLength(2);
  });

  it("names a key that is spelled that way", () => {
    expect(messages("%zz")[0]).toEqual(["match.finished", "Odd"]);
  });

  it("is still decoded where it can be", () => {
    expect(messages("Goal%7Bid%7D")[0]).toEqual(["match.finished", "GoalScored"]);
  });
});
