import { describe, it, expect } from "vitest";

const script = new URL("../../native/js-regex/tests/cases.mjs", import.meta.url).href;

/**
 * native/js-regex runs JavaScript's patterns in the WebAssembly modules. Its tests compare it with cases.json; here
 * JavaScript's own engine says whether those answers still hold.
 */
describe("the cases of the regex module", () => {
  it("have the answers of this engine", async () => {
    const { committed, written } = (await import(/* @vite-ignore */ script)) as Record<"committed" | "written", () => string>;
    // Differs after a change of cases.mjs: run `node native/js-regex/tests/cases.mjs`.
    expect(committed()).toBe(written());
  });
});
