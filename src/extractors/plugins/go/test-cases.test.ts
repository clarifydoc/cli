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
});
