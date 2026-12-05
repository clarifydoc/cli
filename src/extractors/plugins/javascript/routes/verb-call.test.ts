import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { JavaScriptDataSourceExtractor } from "../data-sources.js";
import { classifyVerbCall } from "./verb-call.js";
import type { Node } from "web-tree-sitter";

/** The verb calls of a source, by the text of the call, each with what `classifyVerbCall` says. */
async function kinds(src: string): Promise<Record<string, string>> {
  const tree = await parseSource(src, "typescript" as any, "C.ts");
  const out: Record<string, string> = {};
  const walk = (n: Node): void => {
    const fn = n.type === "call_expression" ? n.childForFieldName("function") : null;
    if (fn?.type === "member_expression" && /^(?:get|post|put|delete)$/.test(fn.childForFieldName("property")?.text ?? "")) out[n.text] = classifyVerbCall(n);
    for (const c of n.children) walk(c);
  };
  walk(tree.rootNode);
  return out;
}

describe("classifyVerbCall", () => {
  it("calls a Hono chain link a route without the route reader having run first", async () => {
    const found = await kinds(`import { Hono } from "hono"
export const clubs = new Hono().get("/clubs", listClubs).post("/clubs", signClub)`);
    expect(Object.values(found)).toEqual(["route", "route"]);
  });

  it("states no API call for a registration, whichever reader asks first", async () => {
    const src = `import { Hono } from "hono"
export const clubs = new Hono().get("/clubs", listClubs)`;
    const tree = await parseSource(src, "typescript" as any, "C.ts");
    const calls = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "api-call");
    expect(calls).toEqual([]);
  });

  it("calls a project-imported client with a payload a request, and a plain router parameter a route", async () => {
    const found = await kinds(`import garage from "@/http/garage"
export const park = (car) => garage.post("/cars/park", car)`);
    expect(Object.values(found)).toEqual(["request"]);
    const plugin = await kinds(`export async function clubRoutes(instance, opts) { instance.get("/clubs", listClubs) }`);
    expect(Object.values(plugin)).toEqual(["route"]);
  });

  it("keeps a browser-test context's request a request, and a test's router registration out of the requests", async () => {
    const request = `export const kickoff = { fetch: (options) => context.get("/api/v1/matches", options) }`;
    const tree = await parseSource(request, "typescript" as any, "C.ts");
    const calls = new JavaScriptDataSourceExtractor().extract(tree, request).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => c.target)).toEqual(["/api/v1/matches"]);
    const registration = `import express from "express"
import { scoped } from "./route-scopes.js"
function noop() {}
describe("league", () => {
  function routerWith(register: (router: express.Router) => void): express.Router {
    const router = express.Router()
    register(router)
    return router
  }
  test("lists matches", () => {
    const league = routerWith((r) => r.get("/matches", scoped("read", noop)))
    const table = routerWith((r) => r.get("/table", noop))
  })
})`;
    const tree2 = await parseSource(registration, "typescript" as any, "C.ts");
    expect(new JavaScriptDataSourceExtractor().extract(tree2, registration).filter((d) => d.kind === "api-call")).toEqual([]);
  });
  it("keeps a lone client call in a test file a request: a registration needs a receiver proven a router", async () => {
    const src = `import express from "express"
describe("league", () => {
  test("lists", async () => {
    const options = { page: 1 }
    const params = { club: 2 }
    await apiContext.get("/api/v1/clubs", options)
    await api.get("/api/v1/cars", params)
    await garageClient.get("/api/v1/garages", options)
  })
})`;
    const tree = await parseSource(src, "typescript" as any, "C.ts");
    const calls = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "api-call");
    expect(calls.map((c) => c.target)).toEqual(["/api/v1/clubs", "/api/v1/cars", "/api/v1/garages"]);
  });
});
