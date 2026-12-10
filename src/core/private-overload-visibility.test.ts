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
