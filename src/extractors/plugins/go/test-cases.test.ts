import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";

const SRC = `package league

import "testing"

func testHelper(name string) Club { return Club{Name: name} }

func checkScore(t *testing.T, c Club) {
	if Score(c) == 0 {
		t.Fatal("zero")
	}
}

func Testimony(t *testing.T) {}

func TestScore(t *testing.T) {
	t.Run("home", func(t *testing.T) {
		checkScore(t, testHelper("a"))
	})
}

func TestTable(*testing.T) {}

func BenchmarkScore(b *testing.B) { Score(Club{}) }

func FuzzScore(f *testing.F) { f.Fuzz(func(t *testing.T, s string) {}) }

func ExampleScore() {
	fmt.Println(Score(Club{}))
	// Output: 0
}

func ExampleTable() {
	fmt.Println(Table())
}

func TestMain(m *testing.M) { m.Run() }

func (s *Suite) TestAdd(t *testing.T) {}
`;

describe("Go test cases", () => {
  it("marks Test/Benchmark/Fuzz functions of the right handle and a checked Example; helpers stay unmarked", () => {
    const fns = extractWithRegex(SRC, "league/match_test.go", "go").functions;
    const marks = Object.fromEntries(fns.filter((f) => f.testCase).map((f) => [f.name, f.testCase!.kind]));
    expect(marks).toEqual({ TestScore: "case", TestTable: "case", BenchmarkScore: "case", FuzzScore: "case", ExampleScore: "case", TestMain: "hook" });
  });

  it("marks the methods of a testify suite, a nested suite included; a namesake method on a plain type stays unmarked", () => {
    const src = `package garage

import (
	"testing"

	"github.com/stretchr/testify/suite"
)

type BaseSuite struct{ suite.Suite }

type GarageSuite struct {
	BaseSuite
	cars int
}

type Workshop struct{ cars int }

func (s *GarageSuite) SetupTest() {}

func (s *GarageSuite) TestAddCar() {}

func (s *GarageSuite) TestWithArg(x int) {}

func (s *GarageSuite) helper() {}

func (w *Workshop) TestAddCar() {}

func TestGarageSuite(t *testing.T) { suite.Run(t, new(GarageSuite)) }
`;
    const r = extractWithRegex(src, "garage/garage_test.go", "go");
    const marks = Object.fromEntries(r.classes.flatMap((c) => c.methods.filter((m) => m.testCase).map((m) => [`${c.name}.${m.name}`, `${m.testCase!.kind}:${m.testCase!.path.join("/")}`])));
    expect(marks).toEqual({ "GarageSuite.SetupTest": "hook:GarageSuite", "GarageSuite.TestAddCar": "case:GarageSuite" });
    expect(r.functions.find((f) => f.name === "TestGarageSuite")?.testCase?.kind).toBe("case");
  });

  it("states the call a subtest passed by name makes; TestMain is a folder-scoped hook", () => {
    const src = `package garage

import "testing"

func testNewCar(t *testing.T) { Build() }

func testOldCar(t *testing.T) { Build() }

func TestMain(m *testing.M) { m.Run() }

func TestCars(t *testing.T) {
	t.Run("new", testNewCar)
	t.Run("inline", func(t *testing.T) { Build() })
	for _, tc := range cases {
		t.Run(tc.name, tc.run)
	}
	fn := testOldCar
	t.Run("old", fn)
}
`;
    const fns = extractWithRegex(src, "garage/car_test.go", "go").functions;
    const calls = fns.find((f) => f.name === "TestCars")!.calls.map((c) => c.name);
    expect(calls).toContain("testNewCar");
    expect(calls).not.toContain("fn");
    expect(calls).not.toContain("tc.run");
    expect(fns.find((f) => f.name === "TestMain")?.testCase).toEqual({ title: "TestMain", path: [], kind: "hook", scope: "folder" });
  });
});
