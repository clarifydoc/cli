import { describe, it, expect } from "vitest";
import type { ClassInfo } from "../../../types/analysis.js";
import { withReturnedStrings } from "./returned-strings.js";

const method = (name: string, line: number, endLine: number, params: string[] = []) =>
  ({ name, line, endLine, params: params.map((p) => ({ name: p, type: "string" })), calls: [] }) as unknown as ClassInfo["methods"][number];

describe("withReturnedStrings", () => {
  it("states the string a parameterless method returns, and nothing for any other body", () => {
    const lines = [
      "func (c *Club) Name() string {",
      '\treturn "derby"',
      "}",
      "func (c *Club) Short() string { return `der` }",
      "func (c *Club) Label() string {",
      "\treturn c.label",
      "}",
      "func (c *Club) Kind(x string) string {",
      '\treturn "cup"',
      "}",
      "func (c *Club) Pick() string {",
      "\tif c.home {",
      '\t\treturn "home"',
      "\t}",
      '\treturn "away"',
      "}",
    ];
    const cls = { name: "Club", methods: [method("Name", 1, 3), method("Short", 4, 4), method("Label", 5, 7), method("Kind", 8, 10, ["x"]), method("Pick", 11, 16)] } as unknown as ClassInfo;
    withReturnedStrings(lines, [cls]);
    expect(cls.methods.map((m) => m.returnsString)).toEqual(["derby", "der", undefined, undefined, undefined]);
  });

  it("reads a literal's escapes as the string they write, and states nothing for one it cannot read", () => {
    const lines = ["func (c *Club) Name() string { return \"der\\\"by\" }", "func (c *Club) Tag() string { return \"\\x41b\" }"];
    const cls = { name: "Club", methods: [method("Name", 1, 1), method("Tag", 2, 2)] } as unknown as ClassInfo;
    withReturnedStrings(lines, [cls]);
    expect(cls.methods.map((m) => m.returnsString)).toEqual(['der"by', undefined]);
  });
});
