import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "./scan-testkit.js";

/**
 * A private overload is no candidate for a call from a file that holds no part of its class, outside the class's own
 * members: the caller cannot see it, so the visible overload is the call's (`start(for: [Ticket])` beside a private
 * `start(for: Ticket)`), never a tie with it. The class's own members still choose among all of them. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "Sources/League/Turnstile.swift": `import Foundation

public struct Ticket {
    public let seat: Int
}

public final class Turnstile {
    public init() {
    }

    public func start(for tickets: [Ticket]) {
        for ticket in tickets {
            start(for: ticket)
        }
    }

    private func start(for ticket: Ticket) {
        print(ticket.seat)
    }
}
`,
  "Sources/League/Steward.swift": `import Foundation

final class Steward {
    func open() {
        let gate = Turnstile()
        let tickets = (0..<3).map { Ticket(seat: $0) }
        gate.start(for: tickets)
    }
}
`,
};

describe("a private overload seen from another file", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  const linksOf = (symbol: string, callName: string) =>
    (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === symbol && l.callName === callName)
      .map((l) => `${l.targetSymbol}:${l.targetLine}:${l.confidence}`);

  it("links the visible overload, never the private one", () => {
    expect(linksOf("Steward.open", "gate.start")).toEqual(["Turnstile.start([Ticket]):11:INFERRED"]);
  });

  it("lets the class's own members reach the private overload", () => {
    expect((scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol.startsWith("Turnstile.start") && l.callName === "start").map((l) => l.targetLine)).toEqual([17]);
  });
});

/** The visible overload left is the pass's choice: each overload of a caller keeps its own link to it. */
describe("a private overload beside the one a caller's overloads reach", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({
      "src/main/java/com/example/league/Latch.java": "package com.example.league;\n\npublic class Latch {\n}\n",
      "src/main/java/com/example/league/LockTable.java": "package com.example.league;\n\npublic interface LockTable {\n    void unlock(Latch item, int count);\n}\n",
      "src/main/java/com/example/league/LockSet.java": "package com.example.league;\n\npublic class LockSet implements LockTable {\n    public void unlock(Latch item, int count) {\n        unlock(null, item, count);\n    }\n\n    private void unlock(Object entry, Latch item, int count) {\n    }\n}\n",
      "src/main/java/com/example/league/Steward.java": "package com.example.league;\n\npublic class Steward {\n    public void release(LockTable lset, Latch lock) {\n        lset.unlock(lock, 0);\n    }\n\n    public void release(LockTable lset, Latch lock, int n) {\n        lset.unlock(lock, n);\n    }\n}\n",
    });
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  it("keeps one link from each overload of the caller", () => {
    const seen = (scan.summary.symbolLinks ?? [])
      .filter((l) => l.callName === "lset.unlock" && l.strategy === "interface-redirect")
      .map((l) => `${l.sourceSymbol}>${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(seen).toEqual(["Steward.release(LockTable,Latch)>LockSet.unlock(Latch,int):4", "Steward.release(LockTable,Latch,int)>LockSet.unlock(Latch,int):4"]);
  });
});

/** Two calls on one line that the visible overloads do not settle: a tie among those, never the private one it rested on. */
describe("a line whose calls the visible overloads do not settle", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({
      "lib/src/main/java/com/example/league/Club.java": `package com.example.league;

  import java.util.function.Function;

  public abstract class Club {
    private Club() {
    }

    public static String registry(Integer injector) {
      return "";
    }

    public static Function<String, String> registry(Runnable bindings) {
      return base -> registry(bindings, base, null);
    }

    public static Function<String, String> registry(Integer parent, Runnable bindings) {
      return base -> registry(bindings, base, null);
    }

    private static String registry(Runnable bindings, String base, Function<String, Integer> factory) {
      return registry(1);
    }
  }
  `,
      "app/src/main/groovy/com/example/league/MatchSpec.groovy": `package com.example.league

  class MatchSpec {
    def parent
    Runnable bindingsAction

    def create() {
      def x = parent ? Club.registry(parent, bindingsAction) : Club.registry(bindingsAction)
      x
    }
  }
  `,
    });
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  it("rests on a visible overload as a tie", () => {
    const seen = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === "MatchSpec.create").map((l) => `${l.targetSymbol}:${l.targetLine}:${l.confidence}`);
    expect(seen).toEqual(["Club.registry(Runnable):13:AMBIGUOUS"]);
  });
});
