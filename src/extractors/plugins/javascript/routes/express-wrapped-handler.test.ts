import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { extractExpressRoutes } from "./express.js";
import type { RouteInfo } from "../../../../types/analysis.js";

/**
 * A handler a wrapper call builds (`router.get("/", scoped("read", listClubs))`) is a route like a plain one, whatever
 * the inner name spells: `getAgeGroups` holds "etag" across a camel-case boundary and `validateKit` holds "valid", and the
 * filter check read the whole call, so the route was dropped as a filter factory.
 */
async function rows(src: string): Promise<string[]> {
  const tree = await parseSource(src, "typescript" as any, "Clubs.ts");
  const routes: RouteInfo[] = [];
  extractExpressRoutes(tree.rootNode, routes);
  return routes.map((r) => `${r.httpMethod} ${r.path} ${r.handler}`);
}

const HEAD = `const router = express.Router();\n`;

describe("Express route whose handler is built by a wrapper call", () => {
  it("keeps the route when the inner name spells a filter word across a camel-case boundary", async () => {
    expect(await rows(HEAD + `router.get("/", scoped("read", getAgeGroups));\nrouter.get("/roster", scoped("read", getAgeGroupRoster));`)).toEqual(["GET / scoped", "GET /roster scoped"]);
  });

  it("keeps the route when the inner name starts with a filter word", async () => {
    expect(await rows(HEAD + `router.get("/kit", scoped("read", validateKit));`)).toEqual(["GET /kit scoped"]);
  });

  it("keeps plain, guarded and wrapped routes side by side", async () => {
    const out = await rows(HEAD + `router.get("/plain", getPlain);\nrouter.get("/guarded", requireAuth, getGuarded);\nrouter.get("/wrapped", scoped("read", getAgeGroups));`);
    expect(out).toEqual(["GET /plain getPlain", "GET /guarded getGuarded", "GET /wrapped scoped"]);
  });

  it("a wrapper whose arguments are only filter calls stays middleware; one that also names a handler is a route", async () => {
    expect(await rows(HEAD + `router.post("/g", withMiddleware(validateBody(schema)));\nrouter.get("/m", asyncHandler(validate(schema)));`)).toEqual([]);
    expect(await rows(HEAD + `router.post("/h", compose(rateLimit(), getH));`)).toEqual(["POST /h compose"]);
  });

  it("still reads a filter factory as middleware, not a handler: a call that is only a guard names no route", async () => {
    expect(await rows(HEAD + `router.get("/open", rateLimit({ max: 5 }));`)).toEqual([]);
    expect(await rows(HEAD + `router.get("/open", requireAuth());`)).toEqual([]);
  });
});
