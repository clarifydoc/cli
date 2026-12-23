/**
 * A route whose handler its file passes on or binds itself (`export { listClubs as GET }`, `export const { GET } =
 * handlers`, `import { login as enter }`): the client's request and the route's tables follow what the route runs, never
 * the project's one other function that bears the name.
 */
import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The analyzed files' request links, route links and data flows, each as one line. */
async function chains(files: Record<string, string>) {
  const root = mkdtempSync(join(tmpdir(), "clarifydoc-exports-"));
  const out = mkdtempSync(join(tmpdir(), "clarifydoc-exports-out-"));
  dirs.push(root, out);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, stableOutput: true });
  const { symbolLinks = [], routeMap = [], dataFlows = [] } = (await loadReportSummary(out)) as unknown as ProjectAnalysis;
  return {
    requests: symbolLinks.filter((l) => l.relation === "http").map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`),
    routes: symbolLinks.filter((l) => l.relation !== "http" && l.sourceSymbol.startsWith("route:")).map((l) => `${l.sourceFile} ${l.sourceSymbol} -> ${l.targetFile}::${l.targetSymbol} ${l.confidence}`),
    rows: routeMap.filter((r) => r.kind === "api").map((r) => `${r.httpMethod} ${r.path} ${r.handler}:${r.line}`),
    flows: dataFlows.map((f) => `${f.entryLabel} ${f.effect} ${f.resource}`),
  };
}

const page = (urls: string[]) => `"use client";\nexport default function Board() {\n  async function load() {\n${urls.map((u) => `    await fetch("${u}");\n`).join("")}  }\n  return <button onClick={load}>go</button>;\n}\n`;
const NEXT = {
  "package.json": `{"name":"league","dependencies":{"next":"15.0.0","react":"19.0.0","@prisma/client":"6.0.0"}}`,
  "lib/db.ts": `import { PrismaClient } from "@prisma/client";\nexport const prisma = new PrismaClient();\n`,
  "app/api/matches/route.ts": `import { prisma } from "../../../lib/db";\n\nexport async function GET() {\n  return Response.json(await prisma.match.findMany());\n}\n`,
};

describe("a Next.js route file that exports its handler under the method's name", () => {
  it("follows the file's own function, an imported one and a re-exported one, and never another route file's GET", async () => {
    const { requests, routes, rows, flows } = await chains({
      ...NEXT,
      "app/board/page.tsx": page(["/api/players", "/api/matches", "/api/clubs", "/api/cups", "/api/referees"]),
      "lib/auth.ts": `import LeagueAuth from "league-auth";\nexport const { handlers, auth } = LeagueAuth({ providers: [] });\n`,
      "lib/cups.ts": `import { prisma } from "./db";\nexport async function listCups() {\n  return Response.json(await prisma.cup.findMany());\n}\n`,
      "app/api/players/route.ts": `import { handlers } from "../../../lib/auth";\nexport const { GET, POST } = handlers;\n`,
      "app/api/clubs/route.ts": `import { prisma } from "../../../lib/db";\nasync function listClubs() {\n  return Response.json(await prisma.club.findMany());\n}\nexport { listClubs as GET };\n`,
      "app/api/cups/route.ts": `import { listCups } from "../../../lib/cups";\nexport { listCups as GET };\n`,
      "app/api/referees/route.ts": `export { listCups as GET } from "../../../lib/cups";\n`,
    });
    expect(requests.sort()).toEqual([
      "GET /api/clubs -> app/api/clubs/route.ts::listClubs",
      "GET /api/cups -> app/api/cups/route.ts::route:GET /api/cups",
      "GET /api/matches -> app/api/matches/route.ts::GET",
      "GET /api/players -> app/api/players/route.ts::route:GET /api/players",
      "GET /api/referees -> app/api/referees/route.ts::route:GET /api/referees",
    ]);
    expect(routes).toEqual(expect.arrayContaining([
      "app/api/cups/route.ts route:GET /api/cups -> lib/cups.ts::listCups EXTRACTED",
      "app/api/referees/route.ts route:GET /api/referees -> lib/cups.ts::listCups EXTRACTED",
    ]));
    expect(routes.filter((r) => r.includes("/api/players") && r.includes("matches/route.ts"))).toEqual([]);
    expect(rows.sort()).toEqual([
      "GET /api/clubs listClubs:2", "GET /api/cups GET:2", "GET /api/matches GET:3", "GET /api/players GET:2", "GET /api/referees GET:1", "POST /api/players POST:2",
    ]);
    const tables = flows.filter((f) => / db-/.test(f)).map((f) => f.toLowerCase());
    expect(tables.sort()).toEqual([
      "board /board db-read club", "board /board db-read cup", "board /board db-read match",
      "get /api/clubs db-read club", "get /api/cups db-read cup", "get /api/matches db-read match", "get /api/referees db-read cup",
    ]);
  });

  it("two route files that each declare GET keep their own", async () => {
    const { requests } = await chains({
      ...NEXT,
      "app/board/page.tsx": page(["/api/matches", "/api/clubs"]),
      "app/api/clubs/route.ts": `import { prisma } from "../../../lib/db";\nexport async function GET() {\n  return Response.json(await prisma.club.findMany());\n}\n`,
    });
    expect(requests.sort()).toEqual(["GET /api/clubs -> app/api/clubs/route.ts::GET", "GET /api/matches -> app/api/matches/route.ts::GET"]);
  });

  it("a value the module exports is not the function another one nests under its name", async () => {
    const { requests, routes, rows } = await chains({
      ...NEXT,
      "app/board/page.tsx": page(["/api/stands"]),
      "app/api/stands/route.ts": `import { wrap } from "league-kit";\nfunction build() {\n  const listStands = () => 1;\n  return listStands;\n}\nconst listStands = wrap(build);\nexport { listStands as GET };\n`,
    });
    expect(requests).toEqual(["GET /api/stands -> app/api/stands/route.ts::route:GET /api/stands"]);
    expect(routes.filter((r) => r.includes("listStands"))).toEqual([]);
    expect(rows).toContain("GET /api/stands GET:7");
  });
});

describe("a route whose handler name another file's function happens to bear", () => {
  it("goes to the import's own function or the route itself, and keeps the handler the linker follows", async () => {
    const { requests } = await chains({
      "package.json": `{"name":"league","dependencies":{"express":"4.0.0"}}`,
      "web/board.js": `export async function load() {\n  await fetch("/api/enter");\n  await fetch("/api/csrf");\n  await fetch("/api/clubs");\n}\n`,
      "server/index.js": `import express from "express";\nimport { csrf } from "league-kit";\nimport { login as enter } from "./auth.js";\nimport { showClub } from "./clubs.js";\nconst app = express();\napp.get("/api/enter", enter);\napp.get("/api/csrf", csrf);\napp.get("/api/clubs", showClub);\n`,
      "server/auth.js": `export function login(req, res) {\n  res.json(1);\n}\n`,
      "server/clubs.js": `export function showClub(req, res) {\n  res.json(1);\n}\n`,
      "server/pit.js": `export function enter() {}\nexport function csrf() {}\n`,
    });
    expect(requests.sort()).toEqual([
      "GET /api/clubs -> server/clubs.js::showClub",
      "GET /api/csrf -> server/index.js::route:GET /api/csrf",
      "GET /api/enter -> server/index.js::route:GET /api/enter",
    ]);
  });

  it("keeps the function of the name where a barrel exports a value bound from it, and drops it for an aliased value", async () => {
    const orm = `import { PrismaClient } from "@prisma/client";\nconst prisma = new PrismaClient();\n`;
    const { requests, flows } = await chains({
      "package.json": `{"name":"league","dependencies":{"express":"4.0.0","@prisma/client":"6.0.0"}}`,
      "web/Board.jsx": page(["/api/clubs", "/api/cups", "/api/cars", "/api/bays"]),
      "server/index.js": `import express from "express";\nimport { listClubs, listCups, listCars, listBays as enter } from "./controllers/index.js";\nconst app = express();\napp.get("/api/clubs", listClubs);\napp.get("/api/cups", listCups);\napp.get("/api/cars", listCars);\napp.get("/api/bays", enter);\n`,
      "server/controllers/index.js": `import { ClubController } from "./club.js";\nimport * as cups from "./cups.js";\nimport carController from "./cars.js";\nimport { wrap } from "async-kit";\nconst clubController = new ClubController();\nexport const listClubs = clubController.listClubs.bind(clubController);\nexport const listCups = cups.listCups;\nexport const { listCars } = carController;\nexport const listBays = wrap(cups.bays);\n`,
      "server/controllers/club.js": `${orm}export class ClubController {\n  async listClubs(req, res) { res.json(await prisma.club.findMany()); }\n}\n`,
      "server/controllers/cups.js": `${orm}export async function listCups(req, res) { res.json(await prisma.cup.findMany()); }\n`,
      "server/controllers/cars.js": `${orm}async function listCars(req, res) { res.json(await prisma.car.findMany()); }\nexport default { listCars };\n`,
      "server/pit.js": `export function enter() {}\n`,
    });
    expect(requests.sort()).toEqual([
      "GET /api/bays -> server/index.js::route:GET /api/bays",
      "GET /api/cars -> server/controllers/cars.js::listCars",
      "GET /api/clubs -> server/controllers/club.js::ClubController.listClubs",
      "GET /api/cups -> server/controllers/cups.js::listCups",
    ]);
    expect(flows.filter((f) => /^Board.* db-read/.test(f)).map((f) => f.toLowerCase()).sort()).toEqual(["board db-read car", "board db-read club", "board db-read cup"]);
  });
});
