import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { loadReportSummary } from "../../../core/report-payload.js";
import type { ProjectAnalysis } from "../../../types/analysis.js";

/**
 * A Svelte child reads its callback props from `$props()` (`let { onClose, onconfirm } = $props()`, a rename
 * `{ onClose: close }`) or `export let release`, and runs them from a handler (`onclick={onClose}`,
 * `onclick={() => bench()}`); the parent hands a function by name under any prop name (`release={releasePlayer}`),
 * one it imports (`onClose={closeBench}`), or an inline closure calling one. The child's click then reaches that
 * function (real-repo FP: the close button of a shared dialog named `onClose` reached nothing).
 */
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "league-web", dependencies: { svelte: "^5.0.0" } }),
  "src/lib/league.ts": `export async function signPlayer(id: string) { return fetch('/api/players/' + id, { method: 'POST' }); }
export function closeBench() { return 1; }
`,
  "src/lib/decoys.ts": `export function release() { return 1; }
export function close() { return 2; }
export function onClose() { return 3; }
export function bench() { return 4; }
`,
  "src/lib/Dialog.svelte": `<script lang="ts">
  let { onClose, onconfirm, label } = $props();
</script>
<button onclick={onClose}>Close {label}</button>
<button onclick={onconfirm}>Confirm</button>
`,
  "src/lib/ClubCard.svelte": `<script lang="ts">
  let { release, bench = () => {} } = $props();
</script>
<button onclick={release}>Release</button>
<button onclick={() => bench()}>Bench</button>
`,
  "src/lib/Renamed.svelte": `<script lang="ts">
  let { onClose: close } = $props();
</script>
<button onclick={close}>Close</button>
`,
  "src/lib/OldStyle.svelte": `<script lang="ts">
  export let release;
  export let label = '';
</script>
<button on:click={release}>{label}</button>
`,
  "src/lib/Page.svelte": `<script lang="ts">
  import Dialog from './Dialog.svelte';
  import ClubCard from './ClubCard.svelte';
  import Renamed from './Renamed.svelte';
  import OldStyle from './OldStyle.svelte';
  import { closeBench, signPlayer } from './league';
  function releasePlayer() {}
  function confirmIt() {}
  function closeIt() {}
</script>
<Dialog onClose={closeBench} onconfirm={confirmIt} label="a" />
<ClubCard release={releasePlayer} bench={() => signPlayer('9')} />
<Renamed onClose={closeIt} />
<OldStyle release={releasePlayer} />
`,
  "src/lib/Lonely.svelte": `<script lang="ts">
  import Dialog from './Dialog.svelte';
</script>
<Dialog label="b" />
`,
};

describe("Svelte callback props", () => {
  let dir: string;
  let summary: ProjectAnalysis;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-svelte-callbacks-"));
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

  const linksFrom = (file: string) =>
    summary.symbolLinks
      .filter((l) => l.sourceFile === file && l.strategy === "dispatch:prop-callback")
      .map((l) => `${l.sourceSymbol} -${l.callName}-> ${l.targetFile}:${l.targetSymbol}`)
      .sort();

  it("runs a function the parent imports, or hands under a lowercase `on` name", () => {
    expect(linksFrom("src/lib/Dialog.svelte")).toEqual(["<setup> -onClose-> src/lib/league.ts:closeBench", "<setup> -onconfirm-> src/lib/Page.svelte:confirmIt"]);
  });

  it("reads a prop no `on` marks, and an inline closure calling an imported function", () => {
    expect(linksFrom("src/lib/ClubCard.svelte")).toEqual(["<setup> -bench-> src/lib/league.ts:signPlayer", "<setup> -release-> src/lib/Page.svelte:releasePlayer"]);
  });

  it("reads a renamed prop and `export let`", () => {
    expect(linksFrom("src/lib/Renamed.svelte")).toEqual(["<setup> -close-> src/lib/Page.svelte:closeIt"]);
    expect(linksFrom("src/lib/OldStyle.svelte")).toEqual(["<setup> -release-> src/lib/Page.svelte:releasePlayer"]);
  });

  it("never links to a top-level namesake, and a parent passing nothing links nothing", () => {
    const into = summary.symbolLinks.filter((l) => l.targetFile === "src/lib/decoys.ts" && l.strategy === "dispatch:prop-callback");
    expect(into).toEqual([]);
    expect(linksFrom("src/lib/Lonely.svelte")).toEqual([]);
  });
});
