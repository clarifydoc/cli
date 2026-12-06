import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** A project directory `club/v2` whose files state `package club`: the import binds `club`, never `v2`. */
const files: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "club/v2/roster.go": `package club

func Sign(name string) string { return name }

func Release(name string) string { return name }
`,
  "match/play.go": `package match

import (
	"example.com/league/club/v2"
	"example.org/stadium"
)

func Kickoff() string {
	v2 := stadium.Open()
	v2.Release("a")
	return club.Sign("b")
}
`,
};

describe("a Go versioned import of a project directory", () => {
  it("binds the name the directory's package clause states", async () => {
    const scan = await scanFiles(files);
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "match/play.go").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`);
      expect(seen).toEqual(["club.Sign>club/v2/roster.go:Sign"]);
    } finally {
      await scan.done();
    }
  });

  it("binds the version name when the directory's clause is the version (its test package aside), and links a mixed directory by the written name", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      "garage/v3/engine.go": "package v3\n\nfunc Start() string { return \"a\" }\n",
      "garage/v3/engine_test.go": "package v3_test\n\nfunc Check() {}\n",
      "kit/v2/gen.go": "//go:build ignore\n\npackage main\n\nfunc main() {}\n",
      "kit/v2/kit.go": "package kit\n\nfunc Build() string { return \"a\" }\n",
      "match/drive.go": `package match

import (
	"example.com/league/garage/v3"
	"example.com/league/kit/v2"
	"example.org/stadium"
)

func Drive() string {
	garage := stadium.Open()
	garage.Start()
	return v3.Start() + kit.Build()
}
`,
    });
    try {
      const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "match/drive.go").map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`).sort();
      expect(seen).toEqual(["kit.Build>kit/v2/kit.go:Build", "v3.Start>garage/v3/engine.go:Start"]);
    } finally {
      await scan.done();
    }
  });
});
