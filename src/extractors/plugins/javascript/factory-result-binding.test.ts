import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A module binds a factory's result and hands it methods (`const warmup = makeWarmup({ async run() {…} })`): those
 * methods are functions of their own (`warmup.run`), and a caller of the bare `warmup` still reaches the factory.
 */
const FILES: Record<string, string> = {
  "package.json": `{"name":"league"}`,
  "src/warmup.ts": `export function makeWarmup(deps: { run(): Promise<void> }) {
  return async () => { await deps.run(); };
}
`,
  "src/clubs.ts": `export async function loadClubs() {}\n`,
  "src/league.ts": `import { makeWarmup } from "./warmup";
import { loadClubs } from "./clubs";
export const warmup = makeWarmup({
  async run() { await loadClubs(); },
});
export async function kickOff() {
  await warmup();
}
const local = makeWarmup({ async run() { await loadClubs(); } });
function scoped(role: string, handler: unknown) { return handler; }
export function kickLocal() {
  local();
}
export function mount(router: { get(path: string, h: unknown): void }) {
  router.get("/warm", scoped("read", local));
}
`,
};

describe("a bound factory result with methods", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-factory-binding-"));
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

  const rows = () => (summary.symbolLinks ?? []).filter((l) => l.strategy !== "reference")
    .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}#${l.targetSymbol} ${l.strategy}`);

  it("keeps the factory link for a call of the binding and links the method's own calls", () => {
    expect(rows()).toContain("kickOff -warmup-> src/warmup.ts#makeWarmup factory-via");
    expect(rows()).toContain("warmup.run -loadClubs-> src/clubs.ts#loadClubs direct");
    expect(rows().filter((r) => r.startsWith("kickOff -warmup->"))).toHaveLength(1);
  });

  it("keeps the factory link for a direct call of a binding the module does not export", () => {
    expect(rows()).toContain("kickLocal -local-> src/warmup.ts#makeWarmup factory-via");
  });

  it("keeps the factory link for the binding handed on as an argument, exported or not", () => {
    expect(rows()).toContain("mount -local-> src/warmup.ts#makeWarmup factory-via");
    expect(rows()).toContain("local.run -loadClubs-> src/clubs.ts#loadClubs direct");
  });
});
