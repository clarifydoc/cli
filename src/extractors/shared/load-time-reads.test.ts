import { describe, it, expect } from "vitest";
import "../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../parsers/parser-manager.js";
import { jsLoadTimeNames } from "../plugins/javascript/load-time.js";
import { pythonLoadTimeNames } from "../plugins/python/load-time.js";

const js = async (src: string) => jsLoadTimeNames((await parseSource(src, "typescript" as never, "x.ts"))!.rootNode);
const py = async (src: string) => pythonLoadTimeNames((await parseSource(src, "python" as never, "x.py"))!.rootNode);

describe("names read while a JS/TS module loads", () => {
  it("reads a top-level call, `extends`, a static field, a decorator and an object value; not function bodies or instance fields", async () => {
    const reads = await js([
      'import { a, b, c, d, e, f, g, h } from "./m";',
      "export const x = a();",
      "export class Striker extends b { static kit = c; shirt = d; run() { return e(); } }",
      "@f() class Keeper {}",
      "export function whistle() { return g(); }",
      "const table = { h };",
    ].join("\n"));
    expect([...reads].filter((n) => "abcdefgh".includes(n) && n.length === 1).sort()).toEqual(["a", "b", "c", "f", "h"]);
  });

  it("follows a function or class the top level uses: its body runs at load", async () => {
    const reads = await js([
      "function init() { return a(); }",
      "const boot = () => b();",
      "class Squad { make() { return c(); } }",
      "function unused() { return d(); }",
      "init(); boot; new Squad();",
    ].join("\n"));
    expect(["a", "b", "c", "d"].filter((n) => reads.has(n))).toEqual(["a", "b", "c"]);
  });

  it("treats a function run on the spot, or handed to a call that runs at load, as load-time", async () => {
    const reads = await js("(() => { a(); })();\nnew Promise((r) => b(r));\napp.get('/x', () => c());\nexport const SQUAD = NAMES.map((n) => d(n));");
    expect(["a", "b", "c", "d"].filter((n) => reads.has(n))).toEqual(["a", "b", "c", "d"]);
  });

  it("does not read a callback inside a function nothing runs at load", async () => {
    const reads = await js("function later() { return NAMES.map((n) => a(n)); }\nconst api = { load() { return b(); }, run: () => c() };\nfunction unused() { return api.load(); }");
    expect(["a", "b", "c"].filter((n) => reads.has(n))).toEqual([]);
  });

  it("follows the methods and arrow values of an object the top level uses", async () => {
    const reads = await js("const api = { load() { return a(); }, run: () => b(), skip() { return d(); } };\nfunction idle() { return e(); }\napi.load();");
    expect(["a", "b", "d", "e"].filter((n) => reads.has(n))).toEqual(["a", "b", "d"]);
  });
});

describe("names read while a Python module loads", () => {
  it("reads top-level calls, class bodies and default values; not function bodies or attribute names", async () => {
    const reads = await py([
      "import a, b, c, d, e",
      "X = a.make()",
      "class Club(b.Base):",
      "    size = c",
      "def f(x=d):",
      "    return e.run()",
      "y = z.e",
    ].join("\n"));
    expect(["a", "b", "c", "d", "e"].filter((n) => reads.has(n))).toEqual(["a", "b", "c", "d"]);
  });

  it("follows a function the top level calls", async () => {
    const reads = await py("def boot():\n    return a.go()\n\ndef idle():\n    return b.go()\n\nboot()\n");
    expect(["a", "b"].filter((n) => reads.has(n))).toEqual(["a"]);
  });
});
