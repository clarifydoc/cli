import { describe, it, expect } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * Table tests: the loop variable over a table of an anonymous struct is typed by the struct's fields, so a call through a
 * field links its declared type, never a local named like the field (`opt := &Whistle{}` beside `tt.opt.String()`).
 */
const files: Record<string, string> = {
  "go.mod": "module example.com/league\n\ngo 1.22\n",
  "kit/kit.go": `package kit

type Formation struct{ Shape string }

func (f Formation) String() string { return f.Shape }

type Whistle struct{}

func (w *Whistle) String() string { return "peep" }

type Referee struct{}

func (r *Referee) Blow() {}

type Pitch struct{}

func (p *Pitch) Context() string { return "" }
`,
  "kit/kit_test.go": `package kit

import (
	"net/http"
	"testing"
)

var lineups = []struct {
	name string
	opt  Formation
}{
	{name: "flat"},
}

func TestFormation(t *testing.T) {
	tests := []struct {
		name string
		opt  Formation \`json:"opt"\`
		ref  *Referee
	}{
		{name: "flat", opt: Formation{Shape: "4-4-2"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.opt.String() == "" {
				t.Fatal("empty")
			}
			tt.ref.Blow()
		})
	}
}

func TestNamesake(t *testing.T) {
	opt := &Whistle{}
	_ = opt.String()
	cases := map[string]struct{ opt Formation }{"a": {}}
	for _, tc := range cases {
		_ = tc.opt.String()
	}
}

func TestPackageTable(t *testing.T) {
	for _, tt := range lineups {
		_ = tt.opt.String()
	}
}

func TestCopy(t *testing.T) {
	cases := map[string]struct{ opt Formation }{"a": {}}
	for name, tc := range cases {
		tc := tc
		t.Run(name, func(t *testing.T) {
			_ = tc.opt.String()
		})
	}
}

func TestInPlace(t *testing.T) {
	opt := &Whistle{}
	_ = opt
	for _, row := range []struct {
		opt Formation
	}{
		{},
	} {
		_ = row.opt.String()
	}
}

func TestUntyped(t *testing.T) {
	opt := &Whistle{}
	_ = opt.String()
	for _, tt := range loadCases() {
		_ = tt.opt.String()
	}
}

func TestLibrary(t *testing.T) {
	tests := []struct{ req *http.Request }{}
	for _, tt := range tests {
		_ = tt.req.Context()
	}
}

func TestTwoTables(t *testing.T) {
	first := []struct{ opt Formation }{{}}
	for _, tt := range first {
		_ = tt.opt.String()
	}
	second := []struct{ opt *Whistle }{{}}
	for _, tt := range second {
		_ = tt.opt.String()
	}
}
`,
};

// The regex reading keeps one row per call name in a function: `tc.opt.String` is read as the `opt.String` row of the line above.
describe.each([["default", undefined, true], ["no ANTLR", "no-antlr", true], ["no tree-sitter, no ANTLR", "no-tree-sitter:go,no-antlr", false]])("a Go table test over an anonymous struct (%s reading)", (_name, features, paths) => {
  it("types the loop variable by the struct's fields", async () => {
    const saved = process.env.CLARIFYDOC_FEATURES;
    if (features) process.env.CLARIFYDOC_FEATURES = features;
    else delete process.env.CLARIFYDOC_FEATURES;
    const scan = await scanFiles(files);
    try {
      const seen = (scan.summary.symbolLinks ?? [])
        .filter((l) => l.sourceFile === "kit/kit_test.go" && l.relation !== "instantiates" && !l.callName.startsWith("Formation") && !l.callName.startsWith("Whistle"))
        .map((l) => `${l.sourceSymbol}:${l.callName}>${l.targetSymbol}:${l.confidence}`)
        .sort();
      expect(seen).toEqual([
        "TestCopy:tc.opt.String>Formation.String:INFERRED",
        "TestFormation:tt.opt.String>Formation.String:INFERRED",
        "TestFormation:tt.ref.Blow>Referee.Blow:INFERRED",
        "TestInPlace:row.opt.String>Formation.String:INFERRED",
        "TestNamesake:opt.String>Whistle.String:INFERRED",
        ...(paths ? ["TestNamesake:tc.opt.String>Formation.String:INFERRED"] : []),
        "TestPackageTable:tt.opt.String>Formation.String:INFERRED",
        "TestUntyped:opt.String>Whistle.String:INFERRED",
        // A range the reading cannot type: the namesake local is the guess (core's tail reading, a stated limit).
        ...(paths ? ["TestUntyped:tt.opt.String>Whistle.String:INFERRED"] : []),
      ]);
    } finally {
      if (saved === undefined) delete process.env.CLARIFYDOC_FEATURES;
      else process.env.CLARIFYDOC_FEATURES = saved;
      await scan.done();
    }
  });
});
