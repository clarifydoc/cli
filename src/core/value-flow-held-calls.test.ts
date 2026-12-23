import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

const FILES: Record<string, string> = {
  "swift/Announcer.swift": `
class Announcer {
    class func track(_ match: String) {}
    class func track(_ match: String, club: String?) {}
    class func track(_ match: String, error: Error, shirt: Int) {}
}
extension Announcer {
    class func track(_ match: String, minute: Int) {}
}
`,
  "swift/MatchService.swift": `
class MatchService {
    func finish(success: (() -> Void)?, failure: ((Error) -> Void)?) {
        success?()
        failure?(MatchError.lost)
    }
    func pause(halted: (() -> Void)?) { halted?() }
    func resume(resumed: (() -> Void)?) { resumed?() }
}
enum MatchError: Error { case lost }
`,
  "swift/MatchScreen.swift": `
class MatchScreen {
    let service = MatchService()
    func finishTapped(club: String) {
        Announcer.track("asked", club: club)
        service.finish(success: {
            Announcer.track("won", club: club)
            print("ok")
        }, failure: { error in
            Announcer.track("lost", error: error, shirt: 3)
            print("no")
        })
    }
    func pauseTapped() {
        service.pause(halted: { Announcer.track("a"); Announcer.track("b", club: "c") })
    }
    func resumeTapped() {
        service.resume(resumed: { Announcer.track("a", minute: 90) })
    }
}
`,
  "java/league/Referee.java": `
package league;

class Referee {
    void whistle(String minute) {}
    void whistle(String minute, int seconds) {}
    void whistle(int minute) {}
    void book(String player, int shirt) {}
    void book(String player) {}
}
`,
  "java/league/Kickoff.java": `
package league;

import java.util.function.Consumer;

class Kickoff {
    void later(Runnable late) { late.run(); }
    void both(Runnable twice) { twice.run(); }
    void folded(Runnable again) { again.run(); }
    void broken(Runnable odd) { odd.run(); }
    void unknown(Runnable maybe) { maybe.run(); }
    void named(Consumer<String> byName) { byName.accept("x"); }
}
`,
  "java/league/Match.java": `
package league;

class Match {
    private final Referee referee = new Referee();
    private final Kickoff kickoff = new Kickoff();

    void end() { kickoff.later(() -> { referee.whistle("90"); }); }
    void half() { kickoff.both(() -> { referee.whistle("45"); referee.whistle("45", 1); }); }
    void again() {
        referee.whistle("90", 1);
        referee.whistle("7");
        kickoff.folded(() -> referee.whistle("91", 8));
    }
    void broken() { kickoff.broken(() -> referee.whistle(1, 2, 3, 4)); }
    void unknown() { kickoff.unknown(() -> referee.whistle(Scoreboard.clock().now())); }
    void book() { kickoff.named(referee::book); }
}
`,
  "kotlin/Kickoff.kt": `
package cup

class Trainer {
    fun drill(minute: Int) {}
    fun drill(minute: String, seconds: Int) {}
    fun drill(minute: String) {}
}

class Session {
    fun later(late: () -> Unit) { late() }
}

class Camp(private val trainer: Trainer, private val session: Session) {
    fun end() { session.later { trainer.drill(90) } }
}
`,
  "csharp/Garage.cs": `
using System;
namespace Cars {
  public class Mechanic {
    public void Fit(string part) {}
    public void Fit(string part, int bay) {}
    public void Fit(int part) {}
  }
  public class Garage {
    public void Later(Action late) { late(); }
    public void Again(Action again) { again(); }
  }
  public class Car {
    private readonly Mechanic mechanic = new Mechanic();
    private readonly Garage garage = new Garage();
    public Car() : this("red") { Action a = () => mechanic.Fit("tyre"); garage.Later(a); }
    public Car(string colour) {}
    public void Repeat() {
      mechanic.Fit("tyre", 3);
      Action b = () => mechanic.Fit("tyre", 4);
      garage.Again(b);
    }
  }
}
`,
  "cpp/bay.cc": `
#include <functional>
struct Tyre { int size; };
struct Wheel { int size; };
class Bay {
 public:
  void Mount(const Tyre& t);
  void Mount(const Wheel& w);
  void Mount(int count, int bay);
  void Later(const std::function<void()>& job);
  void Both(const std::function<void()>& pair);
  void Start(Tyre t, Wheel w);
};
void Bay::Mount(const Tyre& t) {}
void Bay::Mount(const Wheel& w) {}
void Bay::Mount(int count, int bay) {}
void Bay::Later(const std::function<void()>& job) { job(); }
void Bay::Both(const std::function<void()>& pair) { pair(); }
void Bay::Start(Tyre t, Wheel w) {
  Mount(t);
  Later([&]() { Mount(t); });
  Both([&]() { Mount(w); Mount(1, 2); });
}
`,
};

/**
 * A lambda holds the function its body calls. Of an overloaded one that is the overload the call's own arguments
 * reach, also where the call list folds the call into an earlier one written alike.
 */
describe("value-flow: a lambda holds the overload its call reaches", () => {
  let dir: string;
  const flows = new Map<string, string[]>();
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-held-calls-"));
    const root = join(dir, "league");
    for (const [path, text] of Object.entries(FILES)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    for (const l of (await loadReportSummary(join(dir, "out"))).symbolLinks ?? []) {
      if (l.strategy !== "value-flow") continue;
      const key = `${l.sourceSymbol.replace(/\(.*$/, "")} ${l.callName}`;
      flows.set(key, [...(flows.get(key) ?? []), `${l.targetSymbol} ${l.confidence}`].sort());
    }
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("Swift: labels name the overload, in a call folded into an earlier one and in an extension of another file", () => {
    expect(flows.get("MatchService.finish success")).toEqual(["Announcer.track(String,String?) INFERRED"]);
    expect(flows.get("MatchService.finish failure")).toEqual(["Announcer.track(String,Error,Int) INFERRED"]);
    expect(flows.get("MatchService.resume resumed")).toEqual(["Announcer.track(String,Int) INFERRED"]);
  });

  it("two overloads called in one lambda, on one line, are two targets", () => {
    expect(flows.get("MatchService.pause halted")).toEqual(["Announcer.track(String) INFERRED", "Announcer.track(String,String?) INFERRED"]);
    expect(flows.get("Kickoff.both twice.run")).toEqual(["Referee.whistle(String) INFERRED", "Referee.whistle(String,int) INFERRED"]);
  });

  it("Java: count and literal name the overload, and a method reference keeps its target", () => {
    expect(flows.get("Kickoff.later late.run")).toEqual(["Referee.whistle(String) INFERRED"]);
    expect(flows.get("Kickoff.folded again.run")).toEqual(["Referee.whistle(String,int) INFERRED"]);
    expect(flows.get("Kickoff.named byName.accept")).toEqual(["Referee.book(String) INFERRED"]);
  });

  it("a call no overload takes holds none, and a tie is one ambiguous target", () => {
    expect(flows.get("Kickoff.broken odd.run")).toBeUndefined();
    expect(flows.get("Kickoff.unknown maybe.run")).toEqual([expect.stringMatching(/^Referee\.whistle\((?:String|int)\) AMBIGUOUS$/)]);
  });

  it("Kotlin and C#: the call's own overload, in a constructor that runs another too", () => {
    expect(flows.get("Session.later late")).toEqual(["Trainer.drill(Int) INFERRED"]);
    expect(flows.get("Garage.Later late")).toEqual(["Mechanic.Fit(string) INFERRED"]);
    expect(flows.get("Garage.Again again")).toEqual(["Mechanic.Fit(string,int) INFERRED"]);
  });

  it("C++: the argument's type names the overload", () => {
    expect(flows.get("Bay.Later job")).toEqual(["Bay.Mount(const Tyre&) INFERRED"]);
    expect(flows.get("Bay.Both pair")).toEqual(["Bay.Mount(const Wheel&) INFERRED", "Bay.Mount(int,int) INFERRED"]);
  });
});
