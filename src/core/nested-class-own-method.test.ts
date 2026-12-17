import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "./scan-testkit.js";

/**
 * A bare call inside a class nested in a companion object is that class's own method, never the outer trait's method of the
 * name (real-repo FP: an inner `settle()` linked the outer `settle(club, id)`, which takes other arguments).
 */
describe("a nested class's own method beside its outer type's namesake", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/scala/league/Transfers.scala": `package league

trait Transfers {
  def settle(club: String, id: Int): Boolean = new Deal(club).settle()
  def archive(club: String): Boolean = false
}

object Transfers {
  class Deal(club: String) {
    def settle(): Boolean = true
    def close(): Boolean = settle() || force()
    def force(): Boolean = false
  }
  class Loan extends Terms {
    def close(): Boolean = archive()
  }
}
`,
      "src/main/scala/league/Terms.scala": `package league

trait Terms {
  def archive(): Boolean = true
}
`,
    });
  });
  afterAll(() => scan.done());

  const targets = (caller: string, callee: string): string[] =>
    scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller && l.callName === callee).map((l) => l.targetSymbol);

  it("links the class's own method", () => {
    expect(targets("Deal.close", "settle")).toEqual(["Deal.settle"]);
    expect(targets("Deal.close", "force")).toEqual(["Deal.force"]);
  });

  it("links an inherited method before the outer type's", () => {
    expect(targets("Loan.close", "archive")).toEqual(["Terms.archive"]);
  });
});
