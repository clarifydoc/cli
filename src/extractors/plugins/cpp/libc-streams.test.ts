/**
 * E-652: `stdout`, `stderr` and `stdin` are libc's `FILE*`: `new Sink(stdout)` takes the constructor of a `FILE*`, not a tie
 * with the `const char*` and `std::string` ones; a parameter or local of that name states its own type. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `#include <cstdio>
#include <string>
struct Sink {
  Sink(const char* path) {}
  Sink(FILE* file, Sink* log = nullptr) {}
  Sink(std::string text) {}
};
void toScreen() { Sink* sink = new Sink(stdout); }
void toErrors() { Sink* sink = new Sink(stderr); }
void named(std::string stdout) { Sink* sink = new Sink(stdout); }
`;

describe("C++ libc streams as FILE* arguments (E-652)", () => {
  it("picks the FILE* constructor for stdout and stderr, and the declared type for a local of that name", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "sink.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const by = (caller: string) =>
        (scan.summary.symbolLinks ?? [])
          .filter((x) => x.sourceSymbol === caller && x.callName.endsWith("Sink"))
          .map((x) => (x.confidence === "AMBIGUOUS" ? "ambiguous: " : "") + lines[x.targetLine - 1]!.trim());
      expect(by("toScreen")).toEqual(["Sink(FILE* file, Sink* log = nullptr) {}"]);
      expect(by("toErrors")).toEqual(["Sink(FILE* file, Sink* log = nullptr) {}"]);
      // The parameter `stdout` is a string here: the string constructor.
      expect(by("named")).toEqual(["Sink(std::string text) {}"]);
    } finally {
      await scan.done();
    }
  });
});
