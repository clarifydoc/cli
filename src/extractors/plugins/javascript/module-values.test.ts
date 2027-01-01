import { describe, it, expect } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractModuleValues } from "./module-values.js";

async function valuesOf(src: string) {
  const tree = await parseSource(src, "typescript" as never, "x.ts");
  return extractModuleValues(tree, src);
}

describe("extractModuleValues", () => {
  it("folds module constants into an exported object's members (real-repo FP: environment.ts)", async () => {
    expect(
      await valuesOf(`
const IP = 'localhost';
export const environment = {
  production: false,
  apiUrl: 'http://' + IP + ':5000/api/',
  buyLink: 'https://buy.stripe.com/test',
};`),
    ).toEqual({
      "environment.apiUrl": "http://localhost:5000/api/",
      "environment.buyLink": "https://buy.stripe.com/test",
    });
  });

  it("follows a shorthand member to its constant (real-repo FP: config.ts)", async () => {
    expect(await valuesOf(`const PREFIX = "/api";\nexport const config = { PREFIX };`)).toEqual({
      PREFIX: "/api",
      "config.PREFIX": "/api",
    });
  });

  it("keeps an unknown piece as a hole and skips values that are no URL", async () => {
    expect(await valuesOf(`export const API = import.meta.env.VITE_API + '/v1';\nexport const TITLE = 'Shop';`)).toEqual({
      API: "${import.meta.env.VITE_API}/v1",
    });
  });

  it("keeps an API version a URL splices in (real-repo FP: DEFAULT_API_VERSION)", async () => {
    expect(await valuesOf(`const DEFAULT_API_VERSION = 'v1';\nconst API = '/api/';`)).toEqual({
      DEFAULT_API_VERSION: "v1",
      API: "/api/",
    });
  });
});

describe("extractModuleValues — route paths in a report table", () => {
  it("names a computed key by its string enum member and keeps a path member's slug", async () => {
    expect(
      await valuesOf(`
export enum ReportKey { 'squad' = 'squad', fixtures = 'fixtures' }
export const REPORTS: Record<ReportKey, ReportConfig> = {
  [ReportKey.squad]: { dimensions: ['event:player'], detailsPath: 'squad' },
  [ReportKey.fixtures]: { title: 'Fixtures', detailsPath: 'fixtures/upcoming' },
};`),
    ).toEqual({
      "ReportKey.squad": "squad",
      "ReportKey.fixtures": "fixtures",
      "REPORTS.squad.detailsPath": "squad",
      "REPORTS.fixtures.detailsPath": "fixtures/upcoming",
    });
  });

  it("keeps an index route's empty path (real-repo FP: paths.ts)", async () => {
    expect(await valuesOf(`export const paths = { app: { root: { path: '/app' }, dashboard: { path: '' } } } as const;`)).toEqual({
      "paths.app.root.path": "/app",
      "paths.app.dashboard.path": "",
    });
  });
});

describe("module values that name each other", () => {
  it("are each put together once, whatever they grow to", async () => {
    const holes = (name: string, count: number): string => ("${" + name + "}").repeat(count);
    const itself = await valuesOf(`const a = \`/${holes("a", 70)}\`;`);
    expect(Object.keys(itself)).toEqual(["a"]);
    const both = await valuesOf(`const a = \`/${holes("b", 70)}\`;\nconst b = \`/${holes("a", 70)}\`;`);
    expect(Object.keys(both)).toEqual(["a", "b"]);
  });

  it("are filled up to 32 MB in all, the last of them with a hole left", async () => {
    // `b` takes 64 texts of 256 signs, `c` and `d` 64 and 29 of those, `e` the rest.
    const file = (last: number): string =>
      [`const a = '/${"x".repeat(254)}é';`, ...[["b", "a", 64], ["c", "b", 64], ["d", "c", 29], ["e", "b", last]].map(([name, of, count]) => `const ${name} = \`${`\${${of}}`.repeat(count as number)}\`;`)].join("\n");
    const filled = async (last: number) => (await valuesOf(file(last)))["e"]!;
    expect((await filled(60)).includes("${")).toBe(false);
    expect((await filled(61)).includes("${")).toBe(false);
    expect((await filled(62)).endsWith("é${b}")).toBe(true);
  });
});
