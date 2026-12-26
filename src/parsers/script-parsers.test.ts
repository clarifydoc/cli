import { describe, expect, it } from "vitest";
import { Parser } from "web-tree-sitter";
import { ensureLanguagesLoaded } from "../extractors/registry.js";
import { getParserForKey } from "./parser-manager.js";
import { callStackTop, parseText } from "./parse-text.js";

// scripts/lib/parsers.mjs is plain JavaScript a script runs; a variable path keeps tsc out of it.
const path = "../../scripts/lib/parsers.mjs";
const { typescriptParser } = (await import(/* @vite-ignore */ path)) as { typescriptParser: () => Promise<Parser> };

/** The runtime starts once for each load of its module: whoever starts it first decides what everyone else in the process is told of it. */
describe("the parsers of the scripts", () => {
  it("run on a runtime of their own, so the analyzer starts its own whichever comes first", async () => {
    const script = await typescriptParser();
    expect(script).not.toBeInstanceOf(Parser);
    await ensureLanguagesLoaded(["typescript"]);
    const own = await getParserForKey("typescript");
    expect(callStackTop()).toBeGreaterThan(0);
    const text = "export class Car { drive(club: string) { return club; } }\n";
    expect(parseText(own, text)!.rootNode.toString()).toBe(script.parse(text)!.rootNode.toString());
  });
});
