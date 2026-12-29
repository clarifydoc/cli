import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language, RouteInfo } from "../types/analysis.js";

/**
 * A page routed by its place in the tree is its own component where its language says that a file with this ending is one
 * (`manifest.componentExtensions`). Hand-built analyses, as plugins emit them.
 */
function linked(language: Language, path: string, kind: "frontend" | "api" = "frontend"): string[] {
  const route = { httpMethod: "PAGE", path: "/clubs", handler: "Clubs", middleware: [], calls: [], line: 3, kind } as unknown as RouteInfo;
  const file = { filePath: path, projectId: "root", language, functions: [], classes: [], imports: [], exports: [], routes: [route], dataSources: [] };
  return buildSymbolLinks([file as unknown as FileAnalysis]).map((l) => `${l.targetFile}:${l.targetSymbol} ${l.strategy}`);
}

describe("a page that is its own component", () => {
  it.each([
    ["typescript", "pages/clubs.tsx"],
    ["typescript", "pages/clubs.vue"],
    ["typescript", "routes/clubs/+page.svelte"],
    ["javascript", "pages/clubs.jsx"],
    ["javascript", "pages/clubs.vue"],
    ["javascript", "routes/clubs/+page.svelte"],
  ] as const)("%s: %s", (language, path) => {
    expect(linked(language, path)).toEqual([`${path}:<component> route-self`]);
  });

  it("is no router's file, and no route of an API", () => {
    expect(linked("typescript", "src/router.ts")).toEqual([]);
    expect(linked("typescript", "src/clubs.tsx", "api")).toEqual([]);
  });

  it("is none in a language that states no such ending", () => {
    for (const language of ["java", "python", "dart"] as const) expect(linked(language, "pages/clubs.tsx"), language).toEqual([]);
  });
});
