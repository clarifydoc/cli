import { describe, it, expect } from "vitest";
import { markersOf } from "./markers.js";
import { buildEntityGraph } from "./entity-graph.js";
import type { FileAnalysis } from "../types/analysis.js";

describe("markersOf", () => {
  it("is the markers field of a scan that has one", () => {
    expect(markersOf({ markers: ["entity", "typeorm"], decorators: ["Entity()"] })).toEqual(["entity", "typeorm"]);
  });

  it("reads the bare lowercase entries of an old scan's decorators, in order, never the source's own text", () => {
    expect(markersOf({ decorators: ["Entity()", "entity", "typeorm", "table:clubs", "@Table(name = \"clubs\")"] })).toEqual(["entity", "typeorm", "table:clubs"]);
    expect(markersOf({})).toEqual([]);
  });

  it("keeps an old scan's entities in the entity graph", () => {
    const old = {
      filePath: "src/club.entity.ts", language: "typescript", projectId: "root",
      classes: [{ name: "Club", decorators: ["Entity()", "entity", "typeorm"], properties: [{ name: "id", type: "number" }], methods: [], implements: [], line: 1 }],
    } as unknown as FileAnalysis;
    const graph = buildEntityGraph([old]);
    expect(graph.nodes.map((n) => [n.name, n.orm])).toEqual([["Club", "typeorm"]]);
  });
});
