import { describe, it, expect } from "vitest";
import "../../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../../parsers/parser-manager.js";
import { extractExpressRoutes, applyRouterLevelGuards } from "./express.js";
import { JavaScriptDataSourceExtractor } from "../data-sources.js";
import type { RouteInfo } from "../../../../types/analysis.js";

/**
 * A client request and a route registration share one shape (`x.post("/clubs", arg)`): the route reader states a route
 * only on a receiver that is no client, and the data-source reader states no call where a route is registered.
 */
async function read(src: string, file = "C.ts") {
  const tree = await parseSource(src, "typescript" as any, file);
  const routes: RouteInfo[] = [];
  extractExpressRoutes(tree.rootNode, routes);
  applyRouterLevelGuards(tree.rootNode, routes, src);
  const calls = new JavaScriptDataSourceExtractor().extract(tree, src).filter((d) => d.kind === "api-call");
  return { routes: routes.map((r) => `${r.httpMethod} ${r.path}`).sort(), calls: calls.map((c) => `${c.target}@${c.line}`).sort() };
}

describe("a client request is no route", () => {
  it("a client instance built in place, and a project import in a file with no server framework", async () => {
    expect((await read(`import http from "axios"
export const sign = (player) => http.create({ baseURL: "/x" }).post("/players/sign", player)`)).routes).toEqual([]);
    expect((await read(`import garage from "@/http/garage"
export const park = (car) => garage.post("/cars/park", car)`)).routes).toEqual([]);
    expect((await read(`const garage = require("../garage")
garage.put("/cars/park", car)`)).routes).toEqual([]);
  });

  it("keeps a registration on a proven router, a typed Router parameter and a framework file's imported app", async () => {
    expect((await read(`import { Router } from "express"
const league = Router()
league.post("/clubs", createClub)`)).routes).toEqual(["POST /clubs"]);
    expect((await read(`import type { Router } from "express"
export function mount(league: Router) { league.get("/clubs", listClubs) }`)).routes).toEqual(["GET /clubs"]);
    expect((await read(`import express from "express"
import app from "./app"
app.get("/clubs", listClubs)`)).routes).toEqual(["GET /clubs"]);
    expect((await read(`import type { Hono } from "hono"
export function mount(app: Hono) { app.get("/clubs", listClubs) }`)).routes).toEqual(["GET /clubs"]);
  });
});

describe("a route registration is no API call", () => {
  it("states no call on the links of a registration chain on a typed parameter", async () => {
    const out = await read(`import type { Hono } from "hono"
export function mount(app: Hono) {
  app
    .get("/api/clubs", listClubs)
    .post("/api/clubs", createClub)
}`);
    expect(out.routes).toEqual(["GET /api/clubs", "POST /api/clubs"]);
    expect(out.calls).toEqual([]);
  });

  it("keeps the call of a client", async () => {
    const out = await read(`import garage from "@/http/garage"
export const park = (car) => garage.post("/cars/park", car)`);
    expect(out.routes).toEqual([]);
    expect(out.calls.length).toBe(1);
  });
});
