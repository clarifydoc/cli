import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A handler a page imports through a tsconfig alias (`@/api/clubs`) and hands to a shared list: the analysis rewrites the
 * alias to the path from the project root (`src/api/clubs`), and the prop-callback resolver must still read it as an import of
 * the project, so the list's call reaches that page's own function and no other page's. A package subpath (`lodash/debounce`)
 * is no project file and links nothing.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league-web", dependencies: { react: "^18.2.0", lodash: "^4.17.0", utils: "^1.0.0" } }),
  // A root file named like a dependency: `import { pump } from "utils"` is the package, never this file.
  "utils.ts": "export function pump() { return 1; }\n",
  "src/components/Pumped.tsx": `import { Field } from "@/components/Field";
import { pump } from "utils";
export function Pumped() {
  return <Field onChange={pump} onBlur={pump} />;
}
`,
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
  "src/api/clubs.ts": "export async function saveClub(name: string) { return name; }\nexport async function removeClub(id: string) { return id; }\n",
  "src/api/players.ts": "export async function signPlayer(name: string) { return name; }\nexport async function releasePlayer(id: string) { return id; }\n",
  "src/components/MasterList.tsx": `interface MasterListProps<T extends { id: string }> {
  items: T[];
  onCreate: (name: string) => Promise<unknown>;
  onDelete: (id: string) => Promise<unknown>;
}
export function MasterList<T extends { id: string }>({ items, onCreate, onDelete }: MasterListProps<T>) {
  async function handleSubmit() {
    await onCreate("x");
  }
  return (
    <form onSubmit={handleSubmit}>
      {items.map((item) => (
        <button key={item.id} onClick={() => onDelete(item.id)}>Delete</button>
      ))}
    </form>
  );
}
`,
  "src/components/ClubList.tsx": `import { MasterList } from "@/components/MasterList";
import { saveClub, removeClub } from "@/api/clubs";
export function ClubList() {
  return <MasterList items={[]} onCreate={saveClub} onDelete={removeClub} />;
}
`,
  "src/components/PlayerList.tsx": `import { MasterList } from "@/components/MasterList";
import { signPlayer, releasePlayer } from "@/api/players";
export function PlayerList() {
  return <MasterList items={[]} onCreate={signPlayer} onDelete={releasePlayer} />;
}
`,
  "src/components/Search.tsx": `import { Field } from "@/components/Field";
import debounce from "lodash/debounce";
import { throttle } from "lodash/throttle";
export function Search() {
  return <Field onChange={throttle} onBlur={debounce} />;
}
`,
  "src/components/Field.tsx": `export function Field({ onChange, onBlur }: { onChange: () => void; onBlur: () => void }) {
  return <input onChange={() => onChange()} onBlur={() => onBlur()} />;
}
`,
};

describe("a handler imported through a tsconfig alias", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-alias-handler-"));
    const root = join(dir, "league");
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(join(dir, "out"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const reached = (from: string) =>
    (summary.symbolLinks ?? [])
      .filter((l) => l.strategy === "dispatch:prop-callback" && l.sourceFile === "src/components/MasterList.tsx" && l.sourceSymbol.startsWith(from))
      .map((l) => `${l.targetSymbol}@${l.viaUsage?.map((u) => u.file.replace(/^src\/components\//, "")).join(",")}`)
      .sort();

  it("links each call of the list to the import of the page that binds it", () => {
    expect(reached("MasterList.handleSubmit")).toEqual(["saveClub@ClubList.tsx", "signPlayer@PlayerList.tsx"]);
    expect(reached("MasterList")).toEqual(expect.arrayContaining(["removeClub@ClubList.tsx", "releasePlayer@PlayerList.tsx"]));
  });

  it("links nothing for a package named like a root file", () => {
    const toUtils = (summary.symbolLinks ?? []).filter((l) => l.strategy === "dispatch:prop-callback" && l.targetFile === "utils.ts");
    expect(toUtils).toEqual([]);
  });

  it("lists a binding site once in a link's viaUsage", () => {
    for (const l of (summary.symbolLinks ?? []).filter((l) => l.strategy === "dispatch:prop-callback")) {
      const files = (l.viaUsage ?? []).map((u) => `${u.file}:${u.line}`);
      expect(new Set(files).size).toBe(files.length);
    }
  });

  it("links nothing for a package subpath", () => {
    const fromSearch = (summary.symbolLinks ?? []).filter((l) => l.sourceFile === "src/components/Field.tsx" && l.strategy === "dispatch:prop-callback");
    expect(fromSearch).toEqual([]);
  });
});
