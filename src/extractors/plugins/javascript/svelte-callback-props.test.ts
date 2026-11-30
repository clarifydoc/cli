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
  "src/lib/Lex.svelte": `<script lang="ts">
  let { onClose: close, label = '}' } = $props();
</script>
<button onclick={close}>{label}</button>
`,
  "src/lib/Cmt.svelte": `<script lang="ts">
  let {
    onClose: close, // the { brace
    label = 'x'
  } = $props();
</script>
<button onclick={close}>{label}</button>
`,
  "src/lib/Tpl.svelte": `<script lang="ts">
  let { onClose: close, label = \`}\${1}\` } = $props();
</script>
<button onclick={close}>{label}</button>
`,
  "src/lib/Big.svelte": `<script lang="ts">
  let { onClose: close }: { onClose: () => void; field0?: string; field1?: string; field2?: string; field3?: string; field4?: string; field5?: string; field6?: string; field7?: string; field8?: string; field9?: string; field10?: string; field11?: string; field12?: string; field13?: string; field14?: string; field15?: string; field16?: string; field17?: string; field18?: string; field19?: string; field20?: string; field21?: string; field22?: string; field23?: string; field24?: string; field25?: string; field26?: string; field27?: string; field28?: string; field29?: string; field30?: string; field31?: string; field32?: string; field33?: string; field34?: string; field35?: string; field36?: string; field37?: string; field38?: string; field39?: string; field40?: string; field41?: string; field42?: string; field43?: string; field44?: string; field45?: string; field46?: string; field47?: string; field48?: string; field49?: string; field50?: string; field51?: string; field52?: string; field53?: string; field54?: string; field55?: string; field56?: string; field57?: string; field58?: string; field59?: string; field60?: string; field61?: string; field62?: string; field63?: string; field64?: string; field65?: string; field66?: string; field67?: string; field68?: string; field69?: string; field70?: string; field71?: string; field72?: string; field73?: string; field74?: string; field75?: string; field76?: string; field77?: string; field78?: string; field79?: string; field80?: string; field81?: string; field82?: string; field83?: string; field84?: string; field85?: string; field86?: string; field87?: string; field88?: string; field89?: string; } = $props();
</script>
<button onclick={close}>x</button>
`,
  "src/lib/Mod.svelte": `<script context="module" lang="ts">
  export let release = 1;
</script>
<script lang="ts">
  let { label } = $props();
  function go() { release(); }
</script>
<button onclick={go}>{label}</button>
`,
  "src/lib/Two.svelte": `<script lang="ts">
  let { release } = $props();
</script>
<button onclick={release}>x</button>
`,
  "src/lib/More.svelte": `<script lang="ts">
  import Lex from './Lex.svelte';
  import Cmt from './Cmt.svelte';
  import Tpl from './Tpl.svelte';
  import Big from './Big.svelte';
  import Mod from './Mod.svelte';
  import Two from './Two.svelte';
  function closeIt() {}
</script>
<Lex onClose={closeIt} />
<Cmt onClose={closeIt} />
<Tpl onClose={closeIt} />
<Big onClose={closeIt} />
<Mod release={closeIt} label="m" />
<Two release={() => closeIt() && track()} />
`,
  "web/package.json": JSON.stringify({ name: "league-react", dependencies: { react: "^18.0.0" } }),
  "web/src/league.ts": `export function closeBench() { return 1; }
`,
  "web/src/Dialog.tsx": `export function Dialog({ onClose }: { onClose: () => void }) {
  return <button onClick={onClose}>x</button>;
}
`,
  "web/src/Wrapper.tsx": `import { closeBench } from './league';
import { Dialog } from './Dialog';
export function Wrapper({ closeBench }: { closeBench: () => void }) {
  return <Dialog onClose={closeBench} />;
}
export function unused() { return closeBench; }
`,
  "web/src/Host.tsx": `import { Wrapper } from './Wrapper';
export function Host() {
  function mine() {}
  return <Wrapper closeBench={mine} />;
}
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

  it("reads a pattern with a brace in a string, comment or template literal, and a long inline type", () => {
    for (const f of ["Lex", "Cmt", "Tpl", "Big"]) expect(linksFrom(`src/lib/${f}.svelte`), f).toEqual(["<setup> -close-> src/lib/More.svelte:closeIt"]);
  });

  it("takes no prop from a module script's export", () => {
    expect(linksFrom("src/lib/Mod.svelte")).toEqual([]);
  });

  it("keeps a prop that shadows an import of the same name the parent's own, never the import's", () => {
    expect(linksFrom("web/src/Dialog.tsx")).toEqual(["<template> -onClose-> web/src/Host.tsx:Host.mine"]);
  });

  it("hands on no function for a closure that calls two", () => {
    expect(linksFrom("src/lib/Two.svelte")).toEqual([]);
  });
});
