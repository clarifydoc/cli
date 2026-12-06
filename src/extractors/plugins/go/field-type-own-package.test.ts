import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/** A struct's field type is read from the struct's own package first, whatever namesakes other packages hold. */
describe("a Go field type prefers the owner's own package", () => {
  // Nine packages declare `Club`; the owner's package holds a file of methods that sorts before the file declaring it.
  const others: Record<string, string> = {};
  for (let n = 1; n <= 9; n++) others[`a${n}/club.go`] = `package a${n}\n\ntype Club struct{ Id int }\n\nfunc (c Club) Kickoff() {}\n`;

  it("reaches a method the struct promotes when a stub of the type sorts first in the directory", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.22\n",
      ...others,
      "zz/club.go": `package zz

type Club struct {
	Name string
	Dated
}
`,
      "zz/dated.go": `package zz

type Dated struct{}

func (d Dated) IsOpenAt(t int) bool { return true }
`,
      "zz/aaa_money.go": `package zz

func (c Club) Money() int { return 1 }
`,
      "zz/season.go": `package zz

type Season struct{ Club Club }

func (s Season) Open() { s.Club.IsOpenAt(1) }
`,
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "zz/season.go");
      expect(links.map((l) => `${l.callName}>${l.targetFile}:${l.targetSymbol}`)).toEqual(["Club.IsOpenAt>zz/dated.go:Dated.IsOpenAt"]);
    } finally {
      await scan.done();
    }
  });
});
