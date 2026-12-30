import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const script = join(fileURLToPath(new URL("../../scripts/", import.meta.url)), "build-grammar-copies.mjs");
const { hasGenerator, staleCopies } = (await import(/* @vite-ignore */ script)) as { hasGenerator: () => boolean; staleCopies: () => string[] };

describe("the grammars with rules of our own", () => {
  // An install without scripts has no generator (`npm run setup` fetches it).
  it.skipIf(!hasGenerator())("are committed as the patched package generates them", () => {
    expect(staleCopies()).toEqual([]);
  });
});
