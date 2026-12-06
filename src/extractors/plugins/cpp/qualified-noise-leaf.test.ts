/**
 * E-652: a noise-named leaf behind a qualifier the name drops (`std::vector<int>::print(a)`) is no bare `print(a)`, and the
 * two never share a row: the recorder keys the qualified one apart (`callRecorder`'s `\0q`), so a bare call of the project's
 * own `print` after it still links. A reachable shape, which removing the key loses.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const SOURCE = `void print(int shirt) {}
void warmUp(int shirt) {
  std::vector<int>::print(shirt);
  print(shirt);
}
`;

describe("C++ qualified noise-named leaf beside the bare call", () => {
  it("links the bare call after a qualified namesake of the same shape", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "kit.cc": SOURCE });
    try {
      const links = (scan.summary.symbolLinks ?? []).map((l) => `${l.sourceSymbol}@${l.sourceLine} ${l.callName}`);
      expect(links).toEqual(["warmUp@4 print"]);
    } finally {
      await scan.done();
    }
  });
});
