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
const car = {}
garage.put("/cars/park", car)`)).routes).toEqual([]);
  });

  it("keeps the split-file registrations: an imported app, router or api with a handler", async () => {
    const out = async (src: string) => (await read(src)).routes;
    expect(await out(`import app from "../app"
function list(req, res) {}
app.get("/clubs", list)`)).toEqual(["GET /clubs"]);
    expect(await out(`import { app } from "../app"
app.get("/leagues", list)
app.post("/leagues", create)`)).toEqual(["GET /leagues", "POST /leagues"]);
    expect(await out(`import app from "../app"
app.get("/clubs", (req, res) => res.json([]))`)).toEqual(["GET /clubs"]);
    expect(await out(`const router = require("./router")
const { create } = require("./players")
router.post("/players", create)`)).toEqual(["POST /players"]);
    expect(await out(`import { api } from "@/server"
import { listMatches } from "./matches"
api.get("/matches", listMatches)`)).toEqual(["GET /matches"]);
    expect(await out(`import { api } from "@/server"
api.get("/matches", matchesController.list)`)).toEqual(["GET /matches"]);
    expect(await out(`import { api } from "@/server"
api.get("/matches", wrap(async (req, res) => res.json([])))`)).toEqual(["GET /matches"]);
  });

  it("drops a project-imported client whose last argument is a payload", async () => {
    const out = async (src: string) => (await read(src)).routes;
    expect(await out(`import api from "@/http"
export const save = async (row) => api.post("/clubs/save", row)`)).toEqual([]);
    expect(await out(`import api from "@/http"
export function Page() {
  const [form, setForm] = useState({})
  const submit = async () => { await api.post("/clubs/save", form) }
}`)).toEqual([]);
    expect(await out(`import api from "@/http"
export const save = async (form) => api.post("/clubs/save", form.value)`)).toEqual([]);
    expect(await out(`import api from "@/http"
export const save = async () => api.post("/clubs/save", { name: "x" })`)).toEqual([]);
    expect(await out(`import api from "@/http"
export const save = async (keys) => api.post("/clubs/save", Object.keys(keys).map((k) => ({ k })))`)).toEqual([]);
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
