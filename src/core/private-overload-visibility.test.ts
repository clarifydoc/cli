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
      "src/main/java/com/example/league/Pass.java": "package com.example.league;\n\npublic class Pass {\n}\n",
      "src/main/java/com/example/league/Gatekeeper.java": "package com.example.league;\n\npublic interface Gatekeeper {\n    void admit(Pass item, int count);\n}\n",
      "src/main/java/com/example/league/TurnGate.java": "package com.example.league;\n\npublic class TurnGate implements Gatekeeper {\n    public void admit(Pass item, int count) {\n        admit(null, item, count);\n    }\n\n    private void admit(Object entry, Pass item, int count) {\n    }\n}\n",
      "src/main/java/com/example/league/Steward.java": "package com.example.league;\n\npublic class Steward {\n    public void release(Gatekeeper gate, Pass pass) {\n        gate.admit(pass, 0);\n    }\n\n    public void release(Gatekeeper gate, Pass pass, int n) {\n        gate.admit(pass, n);\n    }\n}\n",
    });
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  it("keeps one link from each overload of the caller", () => {
    const seen = (scan.summary.symbolLinks ?? [])
      .filter((l) => l.callName === "gate.admit" && l.strategy === "interface-redirect")
      .map((l) => `${l.sourceSymbol}>${l.targetSymbol}:${l.targetLine}`)
      .sort();
    expect(seen).toEqual(["Steward.release(Gatekeeper,Pass)>TurnGate.admit(Pass,int):4", "Steward.release(Gatekeeper,Pass,int)>TurnGate.admit(Pass,int):4"]);
  });
});

/** Calls the caller sees no private overload for: each of two on one line chooses a visible one, and one nothing settles is a tie among those. */
describe("calls beside a private overload they cannot see", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles({
      "lib/src/main/java/com/example/league/Club.java": `package com.example.league;

  import java.util.function.Function;

  public abstract class Club {
    private Club() {
    }

    public static String enrol(Integer squad) {
      return "";
    }

    public static Function<String, String> enrol(Runnable drill) {
      return base -> enrol(drill, base, null);
    }

    public static Function<String, String> enrol(Integer parent, Runnable drill) {
      return base -> enrol(drill, base, null);
    }

    private static String enrol(Runnable drill, String base, Function<String, Integer> factory) {
      return enrol(1);
    }
  }
  `,
      "app/src/main/groovy/com/example/league/MatchSpec.groovy": `package com.example.league

  class MatchSpec {
    def parent
    Runnable drillAction

    def create() {
      def x = parent ? Club.enrol(parent, drillAction) : Club.enrol(drillAction)
      x
    }

    def draw(List picks) {
      Club.enrol(*picks)
    }
  }
  `,
    });
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  const from = (caller: string): string[] =>
    (scan.summary.symbolLinks ?? []).filter((l) => l.sourceSymbol === caller).map((l) => `${l.targetSymbol}:${l.targetLine}:${l.confidence}`).sort();

  it("each call of one line reaches the visible overload it passes", () => {
    expect(from("MatchSpec.create")).toEqual(["Club.enrol(Integer,Runnable):17:INFERRED", "Club.enrol(Runnable):13:INFERRED"]);
  });

  it("a call nothing settles rests on a visible overload as a tie", () => {
    const seen = from("MatchSpec.draw");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^Club\.enrol\((?:Integer|Runnable|Integer,Runnable)\):\d+:AMBIGUOUS$/);
  });
});
