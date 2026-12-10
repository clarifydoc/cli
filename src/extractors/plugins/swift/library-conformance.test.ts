import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A library type made to conform to a project protocol by an empty extension (`extension URLSessionDataTask: MatchTask {}`)
 * already has every requirement: a call of one on a value of that type is the library's own method, never the protocol's
 * requirement or its default body. A member only the protocol's extension adds is still the type's. A project class
 * that leaves a requirement to the default reaches the default. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "Sources/League/MatchTask.swift": `import Foundation

public protocol MatchTask {
    func resume()

    func cancel()
}

public extension MatchTask {
    func cancel() {
    }

    func describe() -> String {
        return "task"
    }
}

extension URLSessionDataTask: MatchTask {

}
`,
  "Sources/League/Referee.swift": `import Foundation

final class Referee {
    func start(task: URLSessionDataTask) {
        task.resume()
        task.cancel()
        _ = task.describe()
    }
}

final class Scoreboard {
    private var load: URLSessionDataTask?

    func stop() {
        load?.cancel()
        load = nil
    }

    func fetch(request: URLRequest) {
        let task = makeTask(with: request)
        task.resume()
    }

    private func makeTask(with request: URLRequest) -> URLSessionDataTask {
        return URLSession.shared.dataTask(with: request)
    }
}

final class FakeTask: MatchTask {
    func resume() {
    }
}

final class Coach {
    func run(task: FakeTask) {
        task.cancel()
    }
}
`,
};

describe("Swift calls on a library type conforming to a project protocol", () => {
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
      .map((l) => `${l.targetSymbol}:${l.targetLine}`);

  it("leaves a requirement to the library type's own method", () => {
    expect(linksOf("Referee.start", "task.resume")).toEqual([]);
    expect(linksOf("Referee.start", "task.cancel")).toEqual([]);
    expect(linksOf("Scoreboard.stop", "load.cancel")).toEqual([]);
    expect(linksOf("Scoreboard.fetch", "task.resume")).toEqual([]);
  });

  it("reaches a member only the protocol's extension adds", () => {
    expect(linksOf("Referee.start", "task.describe")).toEqual(["MatchTask.describe:13"]);
  });

  it("reaches the default body from a project class that leaves the requirement to it", () => {
    expect(linksOf("Coach.run", "task.cancel")).toEqual(["MatchTask.cancel:10"]);
  });
});
