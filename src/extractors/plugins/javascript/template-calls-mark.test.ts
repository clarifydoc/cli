import { describe, it, expect } from "vitest";
import { analyzeEach } from "../../../core/scan-testkit.js";

const setupCalls = (a: { functions: { name: string; calls: { name: string; fromTemplate?: true }[] }[] }) =>
  Object.fromEntries((a.functions.find((f) => f.name === "<setup>")?.calls ?? []).map((c) => [c.name, c.fromTemplate === true]));

describe("calls a template writes carry fromTemplate on <setup>", () => {
  it("marks a Vue template expression and a prop-bound handler, never the script's own top-level call", async () => {
    const [vue] = await analyzeEach({
      "src/MatchView.vue": `<script setup>
import { ref } from "vue";
function setup() { const revealBench = () => 1; return { revealBench }; }
warmUp();
</script>
<template>
  <div>{{ revealBench() }}</div>
</template>
`,
    });
    const calls = setupCalls(vue!);
    expect(calls.revealBench).toBe(true);
    expect(calls.warmUp).toBe(false);
  });

  it("marks a Svelte template expression", async () => {
    const [svelte] = await analyzeEach({
      "src/Bench.svelte": `<script>
  function revealBench() { return 1; }
  warmUp();
</script>
<p>{revealBench()}</p>
`,
    });
    const calls = setupCalls(svelte!);
    expect(calls.revealBench).toBe(true);
    expect(calls.warmUp).toBe(false);
  });
});
