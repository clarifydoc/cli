import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * Whether an import names a project module is decided once, where the alias rewrite is made: a Vue page handing a dispatch
 * map it imports through `@/` binds as a relative import does; an alias whose target holds no module, and a package named
 * like a root file, bind nothing.
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league-web", dependencies: { vue: "^3.4.0", utils: "^1.0.0" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths: { "@/*": ["./src/*"] } } }),
  "utils.ts": "export const KICKS = { go: () => 1 };\n",
  "src/lib/kicks.ts": "export function kickoff() { return 1; }\nexport const KICKS = { go: kickoff };\n",
  "src/components/Panel.vue": `<script setup lang="ts">
const props = defineProps<{ actions: Record<string, () => void> }>();
</script>
<template><button @click="props.actions.go()">Go</button></template>
`,
  "src/components/Alias.vue": `<script setup lang="ts">
import { KICKS } from "@/lib/kicks";
import Panel from "./Panel.vue";
</script>
<template><Panel :actions="KICKS" /></template>
`,
  "src/components/Relative.vue": `<script setup lang="ts">
import { KICKS } from "../lib/kicks";
import Panel from "./Panel.vue";
</script>
<template><Panel :actions="KICKS" /></template>
`,
  "src/components/Package.vue": `<script setup lang="ts">
import { KICKS } from "utils";
import Panel from "./Panel.vue";
</script>
<template><Panel :actions="KICKS" /></template>
`,
  "src/components/Missing.vue": `<script setup lang="ts">
import { KICKS } from "@/lib/none";
import Panel from "./Panel.vue";
</script>
<template><Panel :actions="KICKS" /></template>
`,
};

describe("an import names a project module by the alias rewrite's answer", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-import-spelling-"));
    const root = join(dir, "league");
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    summary = await loadReportSummary(join(dir, "out"));
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const viaPanel = () => (summary.symbolLinks ?? []).filter((l) => l.strategy === "dispatch:prop-callback" && l.sourceFile === "src/components/Panel.vue");

  it("binds a map imported through an alias, as a relative import does", () => {
    const files = viaPanel().flatMap((l) => (l.viaUsage ?? []).map((u) => u.file)).sort();
    expect(files).toEqual(expect.arrayContaining(["src/components/Alias.vue", "src/components/Relative.vue"]));
  });

  it("binds nothing for a package named like a root file or an alias with no module", () => {
    const files = viaPanel().flatMap((l) => (l.viaUsage ?? []).map((u) => u.file));
    expect(files).not.toContain("src/components/Package.vue");
    expect(files).not.toContain("src/components/Missing.vue");
    expect(viaPanel().map((l) => l.targetFile)).not.toContain("utils.ts");
  });
});
