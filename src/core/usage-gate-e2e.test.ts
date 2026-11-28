import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";
import type { ProjectAnalysis } from "../types/analysis.js";
import { findExportBundle } from "../export/index.js";
import type { Summary } from "../export/types.js";

/**
 * A shared confirm dialog two pages use, each binding its own handler: the club page's
 * confirm saves a club (POST /api/clubs → clubs), the player page's deletes a player
 * (DELETE /api/players/:id → players). The dialog's emit is one link per binding, so a
 * walk entering the dialog from one page must leave it only to that page's handler.
 */
const API = [
  'const express = require("express");',
  'const { Pool } = require("pg");',
  "const app = express();",
  "const pool = new Pool();",
  'app.post("/api/clubs", async (req, res) => {',
  '  await pool.query("INSERT INTO clubs (name) VALUES ($1)", [req.body.name]);',
  "  res.sendStatus(201);",
  "});",
  'app.delete("/api/players/:id", async (req, res) => {',
  '  await pool.query("DELETE FROM players WHERE id = $1", [req.params.id]);',
  "  res.sendStatus(204);",
  "});",
  "app.listen(3000);",
].join("\n");

async function project(files: Record<string, string>): Promise<{ dir: string; summary: ProjectAnalysis }> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-usage-gate-"));
  const root = join(dir, "league");
  for (const [path, text] of Object.entries({ "api/package.json": JSON.stringify({ name: "league-api", dependencies: { express: "4.18.0", pg: "8.11.0" } }), "api/server.js": API, ...files })) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
  return { dir, summary: await loadReportSummary(join(dir, "out")) };
}

/** The tables a screen's data flows reach. */
const tablesOf = (summary: ProjectAnalysis, file: string) =>
  [...new Set((summary.dataFlows ?? []).filter((f) => f.entryKind === "screen" && f.entryFile === file && f.effect.startsWith("db")).map((f) => f.resource))].sort();

describe("an emit returns to the usage it came in by (React callback props)", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "web/package.json": JSON.stringify({ name: "league-web", dependencies: { react: "18.2.0", "react-router-dom": "6.20.0", axios: "1.6.0" } }),
      "web/src/components/ConfirmDialog.tsx": [
        "interface ConfirmDialogProps {",
        "  message: string;",
        "  onConfirm: () => void;",
        "}",
        "export function ConfirmDialog({ message, onConfirm }: ConfirmDialogProps) {",
        "  return (",
        "    <div>",
        "      <p>{message}</p>",
        "      <button onClick={() => onConfirm()}>OK</button>",
        "    </div>",
        "  );",
        "}",
      ].join("\n"),
      "web/src/pages/ClubPage.tsx": [
        'import axios from "axios";',
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "export function ClubPage() {",
        "  async function saveClub() {",
        '    await axios.post("/api/clubs", { name: "Rovers" });',
        "  }",
        '  return <ConfirmDialog message="Save club?" onConfirm={saveClub} />;',
        "}",
      ].join("\n"),
      "web/src/pages/PlayerPage.tsx": [
        'import axios from "axios";',
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "const playerId = 7;",
        "export function PlayerPage() {",
        "  async function deletePlayer() {",
        "    await axios.delete(`/api/players/${playerId}`);",
        "  }",
        '  return <ConfirmDialog message="Release player?" onConfirm={deletePlayer} />;',
        "}",
      ].join("\n"),
      "web/src/App.tsx": [
        'import { BrowserRouter, Routes, Route } from "react-router-dom";',
        'import { ClubPage } from "./pages/ClubPage";',
        'import { PlayerPage } from "./pages/PlayerPage";',
        "export function App() {",
        "  return (",
        "    <BrowserRouter>",
        "      <Routes>",
        '        <Route path="/clubs" element={<ClubPage />} />',
        '        <Route path="/players" element={<PlayerPage />} />',
        "      </Routes>",
        "    </BrowserRouter>",
        "  );",
        "}",
      ].join("\n"),
    }));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("tags each callback link with the tag that binds it", () => {
    const bound = summary.symbolLinks.filter((l) => l.sourceFile === "web/src/components/ConfirmDialog.tsx" && l.relation === "dispatch");
    expect(bound.map((l) => [l.targetSymbol, l.viaUsage]).sort()).toEqual([
      ["ClubPage.saveClub", [{ file: "web/src/pages/ClubPage.tsx", line: 7 }]],
      ["PlayerPage.deletePlayer", [{ file: "web/src/pages/PlayerPage.tsx", line: 8 }]],
    ]);
  });

  it("keeps each page to its own handler's table", () => {
    expect(tablesOf(summary, "web/src/pages/ClubPage.tsx")).toEqual(["clubs"]);
    expect(tablesOf(summary, "web/src/pages/PlayerPage.tsx")).toEqual(["players"]);
  });

  it("lists no page's tables on the shared dialog's own screen, and both on the app rendering both pages", () => {
    expect(tablesOf(summary, "web/src/components/ConfirmDialog.tsx")).toEqual([]);
    expect(tablesOf(summary, "web/src/App.tsx")).toEqual(["clubs", "players"]);
  });

  it("writes the shared dialog's screen spec with neither page's request, and each page's with its own", () => {
    const files = new Map(findExportBundle("screens")!.render(summary as unknown as Summary).map((f) => [f.path, f.content]));
    const spec = (name: string) => files.get(`screens/${name}.md`) ?? "";
    expect(spec("ConfirmDialog")).not.toMatch(/api\/(clubs|players)/);
    expect(spec("ClubPage")).toContain("/api/clubs");
    expect(spec("ClubPage")).not.toContain("/api/players");
    expect(spec("PlayerPage")).toContain("/api/players");
    expect(spec("PlayerPage")).not.toContain("/api/clubs");
  });

  it("drops the other page's handler from the page's own reach", () => {
    const reach = (symbol: string) => summary.symbolReach?.find((r) => r.file.endsWith(`${symbol}.tsx`) && r.symbol === symbol)?.effects.map((e) => e.resource).sort();
    expect(reach("ClubPage")).toEqual(["/api/clubs", "clubs"]);
    expect(reach("PlayerPage")).toEqual(["/api/players/${playerId}", "players"]);
  });
});

describe("an emit returns to the usage it came in by (Vue template refs)", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "web/package.json": JSON.stringify({ name: "league-web", dependencies: { vue: "3.4.0", "vue-router": "4.2.0", axios: "1.6.0" } }),
      "web/src/components/ConfirmDialog.vue": [
        "<template>",
        "  <div>",
        "    <p>{{ message }}</p>",
        '    <button @click="onConfirm">OK</button>',
        "  </div>",
        "</template>",
        "",
        '<script setup lang="ts">',
        "defineProps<{ message: string }>();",
        'const emit = defineEmits<{ (e: "confirm"): void }>();',
        "function onConfirm() {",
        '  emit("confirm");',
        "}",
        "defineExpose({ onConfirm });",
        "</script>",
      ].join("\n"),
      "web/src/pages/ClubPage.vue": [
        "<template>",
        "  <div>",
        '    <button @click="quickSave">Quick save</button>',
        '    <ConfirmDialog ref="dialog" message="Save club?" @confirm="saveClub" />',
        "  </div>",
        "</template>",
        "",
        '<script setup lang="ts">',
        'import { ref } from "vue";',
        'import axios from "axios";',
        'import ConfirmDialog from "../components/ConfirmDialog.vue";',
        "const dialog = ref<InstanceType<typeof ConfirmDialog>>();",
        "function quickSave() {",
        "  dialog.value?.onConfirm();",
        "}",
        "async function saveClub() {",
        '  await axios.post("/api/clubs", { name: "Rovers" });',
        "}",
        "</script>",
      ].join("\n"),
      "web/src/pages/PlayerPage.vue": [
        "<template>",
        '  <ConfirmDialog message="Release player?" @confirm="deletePlayer" />',
        "</template>",
        "",
        '<script setup lang="ts">',
        'import axios from "axios";',
        'import ConfirmDialog from "../components/ConfirmDialog.vue";',
        "const playerId = 7;",
        "async function deletePlayer() {",
        "  await axios.delete(`/api/players/${playerId}`);",
        "}",
        "</script>",
      ].join("\n"),
      // Calls into the dialog through its ref, but binds its confirm in place: no handler of its own to return to.
      "web/src/pages/MatchPage.vue": [
        "<template>",
        "  <div>",
        '    <button @click="skip">Skip</button>',
        '    <ConfirmDialog ref="dialog" message="Kick off?" @confirm="kickedOff = true" />',
        "  </div>",
        "</template>",
        "",
        '<script setup lang="ts">',
        'import { ref } from "vue";',
        'import ConfirmDialog from "../components/ConfirmDialog.vue";',
        "const dialog = ref<InstanceType<typeof ConfirmDialog>>();",
        "const kickedOff = ref(false);",
        "function skip() {",
        "  dialog.value?.onConfirm();",
        "}",
        "</script>",
      ].join("\n"),
      "web/src/router.ts": [
        'import { createRouter, createWebHistory } from "vue-router";',
        'import ClubPage from "./pages/ClubPage.vue";',
        'import PlayerPage from "./pages/PlayerPage.vue";',
        "export const router = createRouter({",
        "  history: createWebHistory(),",
        "  routes: [",
        '    { path: "/clubs", component: ClubPage },',
        '    { path: "/players", component: PlayerPage },',
        "  ],",
        "});",
      ].join("\n"),
    }));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("tags each emit link with the tag that binds it", () => {
    const bound = summary.symbolLinks.filter((l) => l.callName === "emit:confirm");
    expect(bound.map((l) => [l.targetSymbol, l.viaUsage]).sort()).toEqual([
      ["deletePlayer", [{ file: "web/src/pages/PlayerPage.vue", line: 2 }]],
      ["saveClub", [{ file: "web/src/pages/ClubPage.vue", line: 4 }]],
    ]);
  });

  it("returns a page's call into the dialog to that page's handler only", () => {
    expect(summary.symbolLinks.some((l) => l.sourceSymbol === "quickSave" && l.targetSymbol === "onConfirm")).toBe(true);
    expect(tablesOf(summary, "web/src/pages/ClubPage.vue")).toEqual(["clubs"]);
    expect(tablesOf(summary, "web/src/components/ConfirmDialog.vue")).toEqual([]);
  });

  it("keeps the dialog's symbol reach whole, the parents' effects flagged as reached through a binding", () => {
    const reach = summary.symbolReach?.find((r) => r.file === "web/src/components/ConfirmDialog.vue" && r.symbol === "onConfirm");
    const db = reach?.effects.filter((e) => e.kind.startsWith("db")) ?? [];
    expect(db.map((e) => e.resource).sort()).toEqual(["clubs", "players"]);
    expect(db.every((e) => e.viaBinding)).toBe(true);
  });

  it("leaves the dialog through no page's handler for a page that calls into it but binds the event nowhere", () => {
    expect(summary.symbolLinks.some((l) => l.sourceSymbol === "skip" && l.targetSymbol === "onConfirm")).toBe(true);
    expect(tablesOf(summary, "web/src/pages/MatchPage.vue")).toEqual([]);
  });
});

describe("an emit returns to the usage it came in by (a dialog twelve pages bind)", () => {
  // Each page binds its own handler on the shared dialog and calls into it through its ref; each handler
  // deletes from its own table. Every page reaches its own table — however many pages share the dialog —
  // and never another page's.
  const pages = ["Clubs", "Players", "Matches", "Leagues", "Stadiums", "Coaches", "Referees", "Transfers", "Fixtures", "Trophies", "Sponsors", "Injuries"];
  const table = (p: string) => p.toLowerCase();
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    const api = [
      'const express = require("express");',
      'const { Pool } = require("pg");',
      "const app = express();",
      "const pool = new Pool();",
      ...pages.flatMap((p) => [
        `app.delete("/api/${table(p)}/:id", async (req, res) => {`,
        `  await pool.query("DELETE FROM ${table(p)} WHERE id = $1", [req.params.id]);`,
        "  res.sendStatus(204);",
        "});",
      ]),
      "app.listen(3000);",
    ].join("\n");
    const files: Record<string, string> = {
      "api/server.js": api,
      "web/package.json": JSON.stringify({ name: "league-web", dependencies: { vue: "3.4.0", axios: "1.6.0" } }),
      "web/src/components/ConfirmDialog.vue": [
        "<template>",
        '  <button @click="onConfirm">OK</button>',
        "</template>",
        "",
        '<script setup lang="ts">',
        'const emit = defineEmits<{ (e: "confirm"): void }>();',
        "function onConfirm() {",
        '  emit("confirm");',
        "}",
        "defineExpose({ onConfirm });",
        "</script>",
      ].join("\n"),
    };
    for (const p of pages) {
      files[`web/src/pages/${p}Page.vue`] = [
        "<template>",
        "  <div>",
        '    <button @click="quickRemove">Remove</button>',
        `    <ConfirmDialog ref="dialog" @confirm="remove${p}" />`,
        "  </div>",
        "</template>",
        "",
        '<script setup lang="ts">',
        'import { ref } from "vue";',
        'import axios from "axios";',
        'import ConfirmDialog from "../components/ConfirmDialog.vue";',
        "const dialog = ref<InstanceType<typeof ConfirmDialog>>();",
        "function quickRemove() {",
        "  dialog.value?.onConfirm();",
        "}",
        `async function remove${p}() {`,
        `  await axios.delete("/api/${table(p)}/7");`,
        "}",
        "</script>",
      ].join("\n");
    }
    ({ dir, summary } = await project(files));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("links the dialog's emit to every page's handler", () => {
    const bound = summary.symbolLinks.filter((l) => l.callName === "emit:confirm");
    expect(bound.map((l) => l.targetSymbol).sort()).toEqual(pages.map((p) => `remove${p}`).sort());
  });

  it("returns each page's call into the dialog to its own handler's table, and lets the dialog alone reach all of them", () => {
    const tables = (file: string, symbol: string) =>
      [...new Set(summary.symbolReach?.find((r) => r.file === file && r.symbol === symbol)?.effects.filter((e) => e.kind.startsWith("db")).map((e) => e.resource))].sort();
    for (const p of pages) expect(tables(`web/src/pages/${p}Page.vue`, "quickRemove")).toEqual([table(p)]);
    expect(tables("web/src/components/ConfirmDialog.vue", "onConfirm")).toEqual(pages.map(table).sort());
  });

  it("keeps the emits out of the dependency graph: the dialog depends on no page, and closes no cycle with them", () => {
    expect(summary.componentGraph["web/src/components/ConfirmDialog.vue"] ?? []).toEqual([]);
    expect(summary.componentGraph["web/src/pages/ClubsPage.vue"]).toContain("web/src/components/ConfirmDialog.vue");
    expect(summary.healthScore?.penalties?.some((p) => /circular/.test(p.reason)) ?? false).toBe(false);
  });
});

describe("a page rendering the child without binding, or spreading into it", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    ({ dir, summary } = await project({
      "web/package.json": JSON.stringify({ name: "league-web", dependencies: { react: "18.2.0", vue: "3.4.0", axios: "1.6.0" } }),
      "web/src/components/ConfirmDialog.tsx": [
        "interface ConfirmDialogProps {",
        "  message: string;",
        "  onConfirm?: () => void;",
        "}",
        "export function ConfirmDialog({ message, onConfirm }: ConfirmDialogProps) {",
        "  return <button onClick={() => onConfirm?.()}>{message}</button>;",
        "}",
      ].join("\n"),
      "web/src/pages/ClubPage.tsx": [
        'import axios from "axios";',
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "export function ClubPage() {",
        '  async function saveClub() { await axios.post("/api/clubs", { name: "Rovers" }); }',
        '  return <ConfirmDialog message="Save club?" onConfirm={saveClub} />;',
        "}",
      ].join("\n"),
      "web/src/pages/PlayerPage.tsx": [
        'import axios from "axios";',
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "export function PlayerPage() {",
        "  async function deletePlayer() { await axios.delete(`/api/players/7`); }",
        '  return <ConfirmDialog message="Release player?" onConfirm={deletePlayer} />;',
        "}",
      ].join("\n"),
      "web/src/pages/MatchPage.tsx": [
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "export function MatchPage() {",
        '  return <ConfirmDialog message="Kick off?" />;',
        "}",
      ].join("\n"),
      "web/src/pages/SpreadPage.tsx": [
        'import { ConfirmDialog } from "../components/ConfirmDialog";',
        "export function SpreadPage(props: { message: string }) {",
        "  return <ConfirmDialog {...props} />;",
        "}",
      ].join("\n"),
    }));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("states each render as a user of the child, a spread one as open", () => {
    const strategies = summary.symbolLinks.filter((l) => l.strategy?.startsWith("dispatch:renders")).map((l) => [l.sourceFile.split("/").pop(), l.strategy]).sort();
    expect(strategies).toEqual([
      ["ClubPage.tsx", "dispatch:renders"],
      ["MatchPage.tsx", "dispatch:renders"],
      ["PlayerPage.tsx", "dispatch:renders"],
      ["SpreadPage.tsx", "dispatch:renders-open"],
    ]);
    expect(summary.symbolLinks.filter((l) => l.strategy?.startsWith("dispatch:renders")).every((l) => l.relation === "reference")).toBe(true);
  });

  it("gives the page binding nothing no handler, and the page spreading every one", () => {
    expect(tablesOf(summary, "web/src/pages/ClubPage.tsx")).toEqual(["clubs"]);
    expect(tablesOf(summary, "web/src/pages/PlayerPage.tsx")).toEqual(["players"]);
    expect(tablesOf(summary, "web/src/pages/MatchPage.tsx")).toEqual([]);
    expect(tablesOf(summary, "web/src/pages/SpreadPage.tsx")).toEqual(["clubs", "players"]);
  });
});
