import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * An object of handlers a component hands its child (`actions={tableActions}`, `tableActions = { sellCar: handleSell }`):
 * the child's markup hands a member of it on whole (`onClick={actions.sellCar}`) and that click runs the parent's
 * function, only through the parent that binds it. A sibling component taking another object under the same prop
 * name, and a member the object does not hold, link nothing. Labels written by hand.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "garage-probe", dependencies: { react: "^18.2.0" } }),
  "src/api.ts": `export async function sellCarRequest(id: number) { await fetch('/api/cars/' + id, { method: 'DELETE' }); }
export async function parkCarRequest(id: number) { await fetch('/api/parking/' + id, { method: 'POST' }); }
`,
  "src/CarTable.tsx": `export interface TableActions { sellCar: () => void; parkCar: () => void; washCar: () => void }
export function CarTable({ actions }: { actions: TableActions }) {
  return <div><button onClick={actions.sellCar}>sell</button><button onClick={actions.washCar}>wash</button></div>;
}
export function PropsTable(props: { actions: TableActions }) {
  return <button onClick={props.actions.parkCar}>park</button>;
}
`,
  "src/Garage.tsx": `import { sellCarRequest, parkCarRequest } from './api';
import { CarTable, PropsTable } from './CarTable';
export function Garage() {
  const handleSell = () => sellCarRequest(1);
  const handlePark = async () => { await parkCarRequest(2); };
  const tableActions = { sellCar: handleSell, parkCar: handlePark, open: () => setOpen(true) };
  return <div><CarTable actions={tableActions} /><PropsTable actions={tableActions} /></div>;
}
`,
  "src/Showroom.tsx": `import { CarTable } from './CarTable';
export function Showroom() {
  const handleSell = () => console.log('no request');
  const otherActions = { sellCar: handleSell };
  return <CarTable actions={otherActions} />;
}
`,
};

describe("a member of an object of handlers handed on whole", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-bare-member-"));
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(dir, "app", path)), { recursive: true });
      await writeFile(join(dir, "app", path), text);
    }
    await analyze({ projectRoot: join(dir, "app"), outputDir: join(dir, "out"), lsp: false, gitHistory: false });
    summary = await loadReportSummary(join(dir, "out"));
  }, 120_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const from = (file: string) =>
    summary.symbolLinks
      .filter((l) => l.sourceFile === file && l.relation === "dispatch")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}:${l.targetSymbol}`)
      .sort();

  it("reaches the parent's function through the object, for the parent that passes it", () => {
    const links = from("src/CarTable.tsx");
    expect(links).toContain("<template> -actions.sellCar-> src/Garage.tsx:Garage.handleSell");
    expect(links).toContain("<template> -actions.sellCar-> src/Showroom.tsx:Showroom.handleSell");
    expect(links).toContain("<template> -props.actions.parkCar-> src/Garage.tsx:Garage.handlePark");
  });
  it("keeps each parent's object to its own page", () => {
    const own = summary.symbolLinks.filter((l) => l.sourceFile === "src/CarTable.tsx" && l.callName === "actions.sellCar");
    // Each target is reached only through the page that binds its object.
    expect(own.map((l) => [l.targetFile, l.viaUsage?.map((u) => u.file)]).sort()).toEqual([["src/Garage.tsx", ["src/Garage.tsx"]], ["src/Showroom.tsx", ["src/Showroom.tsx"]]]);
  });
  it("links no member the object does not hold", () => {
    expect(from("src/CarTable.tsx").some((l) => l.includes("washCar"))).toBe(false);
  });
});
