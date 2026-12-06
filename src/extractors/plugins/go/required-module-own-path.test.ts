import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const files = (goMod: string): Record<string, string> => ({
  "go.mod": goMod,
  "models/step.go": `package models

type Step struct{ Name string }

func (s *Step) String() string { return s.Name }
`,
  "models/lineup.go": `package models

import "example.com/kitlib/model"

func Lineup() string {
	var first model.Step
	return first.String() + (&model.Step{Name: "a"}).String()
}
`,
  "models/own.go": `package models

import "example.com/models"

func Own() string {
	var second models.Step
	return second.String()
}
`,
});

describe("a Go import under the module's own path that go.mod requires as a module", () => {
  it("is a library: its types link no project namesake (real-repo FP)", async () => {
    const scan = await scanFiles(files("module example.com\n\ngo 1.22\n\nrequire example.com/kitlib v1.2.0\n"));
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "models/lineup.go").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`);
      expect(seen).toEqual([]);
    } finally {
      await scan.done();
    }
  });

  it("stays the project's when go.mod requires no such module", async () => {
    const scan = await scanFiles(files("module example.com\n\ngo 1.22\n\nrequire example.org/stadium v1.3.0\n"));
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "models/lineup.go").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`);
      expect(seen.length).toBeGreaterThan(0);
    } finally {
      await scan.done();
    }
  });
});
