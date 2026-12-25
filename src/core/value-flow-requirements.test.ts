import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import { analyze } from "./analyzer.js";
import { loadReportSummary } from "./report-payload.js";

/** The value-flow links of a project of the given files, as `source@line -> target`. */
async function flowsOf(files: Readonly<Record<string, string>>): Promise<string[]> {
  const dir = await mkdtemp(join(tmpdir(), "clarifydoc-requirements-"));
  try {
    const root = join(dir, "league");
    for (const [name, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), text);
    }
    await analyze({ projectRoot: root, outputDir: join(dir, "out"), lsp: false, gitHistory: false, stableOutput: true });
    const summary = await loadReportSummary(join(dir, "out"));
    return (summary.symbolLinks ?? [])
      .filter((l) => l.strategy === "value-flow")
      .map((l) => `${l.sourceSymbol}@${l.sourceLine} -> ${l.targetSymbol}`)
      .sort();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("value-flow: a function handed to a requirement reaches the methods implementing it", { timeout: 30_000 }, () => {
  it("Swift: each class of the protocol runs the closure, a namesake class and the decorator's own closure do not", async () => {
    expect(await flowsOf({
      "Bay.swift": [
        "protocol Bay {",
        "  func wash(_ car: Int, done: @escaping () -> Void)",
        "}",
        "class TunnelBay: Bay {",
        "  func wash(_ car: Int, done: @escaping () -> Void) {",
        "    done()",
        "  }",
        "}",
        "class LoggingBay: Bay {",
        "  let inner: Bay",
        "  init(inner: Bay) { self.inner = inner }",
        "  func wash(_ car: Int, done: @escaping () -> Void) {",
        "    inner.wash(car, done: {",
        "      self.note()",
        "      done()",
        "    })",
        "  }",
        "  func note() {}",
        "}",
        "class Stadium {",
        "  func wash(_ seat: Int, done: @escaping () -> Void) {",
        "    done()",
        "  }",
        "}",
        "",
      ].join("\n"),
      "Garage.swift": [
        "class Garage {",
        "  let bay: Bay",
        "  init(bay: Bay) { self.bay = bay }",
        "  func open() {",
        "    bay.wash(1, done: { self.sweep() })",
        "  }",
        "  func sweep() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual([
      "LoggingBay.wash@15 -> Garage.sweep",
      "TunnelBay.wash@6 -> Garage.sweep",
      "TunnelBay.wash@6 -> LoggingBay.note",
    ]);
  });

  it("Java: the overload the call names, and only the classes a value of the receiver's type can be", async () => {
    expect(await flowsOf({
      "src/main/java/com/example/garage/Bay.java": [
        "package com.example.garage;",
        "interface Bay {",
        "  void wash(int car, Runnable done);",
        "  void wash(String plate, Runnable done);",
        "}",
        "interface QuickBay extends Bay {}",
        "class TunnelBay implements QuickBay {",
        "  public void wash(int number, Runnable finished) { finished.run(); }",
        "  public void wash(String plate, Runnable finished) { finished.run(); }",
        "}",
        "class HandBay implements Bay {",
        "  public void wash(int car, Runnable done) { done.run(); }",
        "  public void wash(String plate, Runnable done) { done.run(); }",
        "}",
        "class Garage {",
        "  private Bay bay;",
        "  private QuickBay quick;",
        "  void byNumber() { bay.wash(1, this::sweep); }",
        "  void byPlate() { bay.wash(\"AB\", this::lock); }",
        "  void quickly() { quick.wash(3, this::shine); }",
        "  void sweep() {}",
        "  void lock() {}",
        "  void shine() {}",
        "}",
        "",
      ].join("\n"),
      "src/test/java/com/example/garage/FakeBay.java": [
        "package com.example.garage;",
        "class FakeBay implements Bay {",
        "  public void wash(int car, Runnable done) { done.run(); }",
        "  public void wash(String plate, Runnable done) { done.run(); }",
        "}",
        "",
      ].join("\n"),
    })).toEqual([
      "HandBay.wash(String,Runnable)@13 -> Garage.lock",
      "HandBay.wash(int,Runnable)@12 -> Garage.sweep",
      "TunnelBay.wash(String,Runnable)@9 -> Garage.lock",
      "TunnelBay.wash(int,Runnable)@8 -> Garage.shine",
      "TunnelBay.wash(int,Runnable)@8 -> Garage.sweep",
    ]);
  });

  it("Java: an abstract method hands it to the overrides below the class it is called on", async () => {
    expect(await flowsOf({
      "Lift.java": [
        "package com.example.garage;",
        "abstract class Lift {",
        "  abstract void raise(Runnable up);",
        "}",
        "abstract class HeavyLift extends Lift {",
        "  void start() { raise(this::ready); }",
        "  void ready() {}",
        "}",
        "class PitLift extends HeavyLift {",
        "  void raise(Runnable up) { up.run(); }",
        "}",
        "class PostLift extends HeavyLift {",
        "  void raise(Runnable up) { up.run(); }",
        "}",
        "class LightLift extends Lift {",
        "  void raise(Runnable up) { up.run(); }",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["PitLift.raise@10 -> HeavyLift.ready", "PostLift.raise@13 -> HeavyLift.ready"]);
  });

  it("Java: past an abstract class that leaves the interface's method to its subclasses", async () => {
    expect(await flowsOf({
      "Bay.java": [
        "package com.example.garage;",
        "interface Bay {",
        "  void wash(Runnable done);",
        "}",
        "abstract class SharedBay implements Bay {",
        "  public abstract void wash(Runnable done);",
        "}",
        "class TunnelBay extends SharedBay {",
        "  public void wash(Runnable done) { done.run(); }",
        "}",
        "class HandBay extends SharedBay {",
        "  public void wash(Runnable done) { done.run(); }",
        "}",
        "class SoloBay implements Bay {",
        "  public void wash(Runnable done) { done.run(); }",
        "}",
        "class Garage {",
        "  private Bay bay;",
        "  void open() { bay.wash(this::sweep); }",
        "  void sweep() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["HandBay.wash@12 -> Garage.sweep", "SoloBay.wash@15 -> Garage.sweep", "TunnelBay.wash@9 -> Garage.sweep"]);
  });

  it("C#: a named argument by the requirement's parameter, whatever the method calls its own", async () => {
    expect(await flowsOf({
      "Bay.cs": [
        "using System;",
        "public interface IBay {",
        "  void Wash(int car, Action done, Action failed);",
        "}",
        "public class TunnelBay : IBay {",
        "  public void Wash(int number, Action finished, Action broken) {",
        "    finished();",
        "    broken();",
        "  }",
        "}",
        "public class HandBay : IBay {",
        "  public void Wash(int car, Action done, Action failed) {",
        "    done();",
        "  }",
        "}",
        "public class Garage {",
        "  private readonly IBay _bay;",
        "  public Garage(IBay bay) { _bay = bay; }",
        "  public void Close() { _bay.Wash(failed: Alarm, done: Lock, car: 2); }",
        "  void Alarm() {}",
        "  void Lock() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["HandBay.Wash@13 -> Garage.Lock", "TunnelBay.Wash@7 -> Garage.Lock", "TunnelBay.Wash@8 -> Garage.Alarm"]);
  });

  it("C# and Kotlin: a named argument goes by the place the declared type gives it, not to a namesake standing elsewhere", async () => {
    expect(await flowsOf({
      "Bay.cs": [
        "using System;",
        "public interface IBay {",
        "  void Wash(Action done, Action failed);",
        "}",
        "public class TunnelBay : IBay {",
        "  public void Wash(Action failed, Action done) {",
        "    failed();",
        "    done();",
        "  }",
        "}",
        "public class Garage {",
        "  private readonly IBay _bay;",
        "  public Garage(IBay bay) { _bay = bay; }",
        "  public void Close() { _bay.Wash(done: Lock, failed: Alarm); }",
        "  void Alarm() {}",
        "  void Lock() {}",
        "}",
        "public class HandBay : IBay {",
        "  public void Wash(Action done, Action failed) {",
        "    done();",
        "  }",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["HandBay.Wash@20 -> Garage.Lock", "TunnelBay.Wash@7 -> Garage.Lock", "TunnelBay.Wash@8 -> Garage.Alarm"]);
    expect(await flowsOf({
      "Bay.kt": [
        "package com.example.garage",
        "interface Bay { fun wash(done: () -> Unit, failed: () -> Unit) }",
        "class TunnelBay : Bay {",
        "  override fun wash(completed: () -> Unit, done: () -> Unit) {",
        "    completed()",
        "  }",
        "}",
        "class HandBay : Bay {",
        "  override fun wash(done: () -> Unit, failed: () -> Unit) {",
        "    done()",
        "  }",
        "}",
        "class Garage(private val bay: Bay) {",
        "  fun close() { bay.wash(done = ::lock, failed = ::alarm) }",
        "  fun alarm() {}",
        "  fun lock() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["HandBay.wash@10 -> Garage.lock", "TunnelBay.wash@5 -> Garage.lock"]);
  });

  it("a decorator written in two files keeps its own function off itself", async () => {
    const forward = "extension LoggingBay {\n  func forward(_ car: Int) {\n    inner.wash(car, done: { self.note() })\n  }\n}\n";
    expect(await flowsOf({
      "Bay.swift": [
        "protocol Bay {",
        "  func wash(_ car: Int, done: @escaping () -> Void)",
        "}",
        "class TunnelBay: Bay {",
        "  func wash(_ car: Int, done: @escaping () -> Void) {",
        "    done()",
        "  }",
        "}",
        "class LoggingBay: Bay {",
        "  let inner: Bay",
        "  init(inner: Bay) { self.inner = inner }",
        "  func wash(_ car: Int, done: @escaping () -> Void) {",
        "    done()",
        "  }",
        "  func note() {}",
        "}",
        "",
      ].join("\n"),
      "LoggingBay+Forward.swift": forward,
    })).toEqual(["TunnelBay.wash@6 -> LoggingBay.note"]);
    expect(await flowsOf({
      "Bay.cs": [
        "using System;",
        "public interface IBay { void Wash(int car, Action done); }",
        "public class TunnelBay : IBay {",
        "  public void Wash(int car, Action done) {",
        "    done();",
        "  }",
        "}",
        "public partial class LoggingBay : IBay {",
        "  private readonly IBay _inner;",
        "  public LoggingBay(IBay inner) { _inner = inner; }",
        "  public void Wash(int car, Action done) {",
        "    done();",
        "  }",
        "}",
        "",
      ].join("\n"),
      "Forward.cs": "using System;\npublic partial class LoggingBay {\n  void Forward(int car) { _inner.Wash(car, Note); }\n  void Note() {}\n}\n",
    })).toEqual(["TunnelBay.Wash@5 -> LoggingBay.Note"]);
  });

  /** A generic interface with a handler per event, each on its own line from 10 on, and the fields of `Referee` calling `score`. */
  const handlers = (declared: string, bodies: readonly string[]): Record<string, string> => ({
    "Handler.java": [
      "package com.example.league;",
      "class Event {}",
      "class Goal extends Event {}",
      "class Foul extends Event {}",
      "class Card {}",
      "class Shot<S> {}",
      "interface Handler<T> {",
      "  void handle(T event, Runnable done);",
      "}",
      ...bodies,
      "class Referee {",
      `  private ${declared} events;`,
      "  void whistle() { events.handle(null, this::score); }",
      "  void score() {}",
      "}",
      "",
    ].join("\n"),
  });
  const handler = (name: string, of: string, head = "class"): string =>
    `${head} ${name} { public void handle(${/<(.*)>$/.exec(of)?.[1] ?? "Object"} event, Runnable done) { done.run(); } }`;
  const reachedBy = async (declared: string, bodies: readonly string[]): Promise<string[]> =>
    (await flowsOf(handlers(declared, bodies))).map((row) => row.slice(0, row.indexOf(".")));

  it("a generic interface: never the implementer of another type argument", async () => {
    const bodies = [
      handler("GoalHandler implements Handler<Goal>", "Handler<Goal>"),
      handler("LateGoalHandler implements Handler<Goal>", "Handler<Goal>"),
      handler("FoulHandler implements Handler<Foul>", "Handler<Foul>"),
      handler("TextHandler implements Handler<String>", "Handler<String>"),
    ];
    expect(await reachedBy("Handler<Goal>", bodies)).toEqual(["GoalHandler", "LateGoalHandler"]);
    expect(await reachedBy("Handler<String>", bodies)).toEqual(["TextHandler"]);
  });

  it("a generic interface: an argument nobody can tell apart rules nothing out", async () => {
    const bodies = [
      handler("GoalHandler implements Handler<Goal>", "Handler<Goal>"),
      handler("EventHandler implements Handler<Event>", "Handler<Event>"),
      handler("AnyHandler<E> implements Handler<E>", "Handler<E>"),
      handler("RawHandler implements Handler", "Handler<Object>"),
      handler("CardHandler implements Handler<Card>", "Handler<Card>"),
    ];
    // A type above or below the declared one may stand for it where the interface is variant; a letter or no argument may be any.
    expect(await reachedBy("Handler<Goal>", bodies)).toEqual(["AnyHandler", "EventHandler", "GoalHandler", "RawHandler"]);
    expect(await reachedBy("Handler<? extends Event>", bodies)).toEqual(["AnyHandler", "CardHandler", "EventHandler", "GoalHandler", "RawHandler"]);
    expect(await reachedBy("Handler", bodies)).toEqual(["AnyHandler", "CardHandler", "EventHandler", "GoalHandler", "RawHandler"]);
  });

  it("a generic interface stated without its type arguments: by the type the method itself takes", async () => {
    expect(await flowsOf({
      "events.ts": [
        "export class Goal { minute = 1; by = \"\" }",
        "export class Foul { minute = 1; card = \"\" }",
        "export interface Timed { minute: number }",
        "export interface Handler<T> { handle(event: T, done: () => void): void }",
        "",
      ].join("\n"),
      "handlers.ts": [
        "import { Goal as Strike, Foul, type Handler, type Timed } from \"./events\";",
        "export class GoalHandler implements Handler<Strike> { handle(event: Strike, done: () => void): void { done(); } }",
        "export class FoulHandler implements Handler<Foul> { handle(event: Foul, done: () => void): void { done(); } }",
        "export class TimedHandler implements Handler<Timed> { handle(event: Timed, done: () => void): void { done(); } }",
        "export class EitherHandler implements Handler<Foul | Strike> { handle(event: Foul | Strike, done: () => void): void { done(); } }",
        "",
      ].join("\n"),
      "referee.ts": [
        "import { Goal, type Handler } from \"./events\";",
        "function score(): void {}",
        "export function whistle(goals: Handler<Goal>): void { goals.handle(new Goal(), score); }",
        "",
      ].join("\n"),
    })).toEqual(["EitherHandler.handle@5 -> score", "GoalHandler.handle@2 -> score", "TimedHandler.handle@4 -> score"]);
    expect(await flowsOf({
      "Handler.kt": [
        "package com.example.league",
        "class Goal",
        "class Foul",
        "interface Handler<T> { fun handle(event: T, done: () -> Unit) }",
        "class GoalHandler : Handler<Goal> { override fun handle(event: Goal, done: () -> Unit) { done() } }",
        "class LateGoalHandler : Handler<Goal> { override fun handle(event: Goal, done: () -> Unit) { done() } }",
        "class FoulHandler : Handler<Foul> { override fun handle(event: Foul, done: () -> Unit) { done() } }",
        "class Referee(private val goals: Handler<Goal>) {",
        "  fun whistle() { goals.handle(Goal(), ::score) }",
        "  fun score() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["GoalHandler.handle@5 -> Referee.score", "LateGoalHandler.handle@6 -> Referee.score"]);
  });

  it("C#: of a class stating the generic interface twice, the method of the asked type", async () => {
    expect(await flowsOf({
      "Handler.cs": [
        "using System;",
        "public class Goal {}",
        "public class Foul {}",
        "public interface IHandler<T> { void Handle(T evt, Action done); }",
        "public class GoalHandler : IHandler<Goal> { public void Handle(Goal evt, Action done) { done(); } }",
        "public class FoulHandler : IHandler<Foul> { public void Handle(Foul evt, Action done) { done(); } }",
        "public class CardHandler : IHandler<Foul>, IHandler<Goal> {",
        "  public void Handle(Foul evt, Action done) { done(); }",
        "  public void Handle(Goal evt, Action done) { done(); }",
        "}",
        "public class Referee {",
        "  private readonly IHandler<Goal> _goals;",
        "  public Referee(IHandler<Goal> goals) { _goals = goals; }",
        "  public void Whistle() { _goals.Handle(new Goal(), Score); }",
        "  void Score() {}",
        "}",
        "",
      ].join("\n"),
    })).toEqual(["CardHandler.Handle(Goal,Action)@9 -> Referee.Score", "GoalHandler.Handle@5 -> Referee.Score"]);
  });

  it("counts only the implementers the receiver can be: a wide interface beside a narrow one extending it", async () => {
    const wide = Array.from({ length: 9 }, (_, i) => `class Bay${i} implements Bay { public void wash(Runnable done) { done.run(); } }`);
    expect(await flowsOf({
      "Bay.java": [
        "package com.example.garage;",
        "interface Bay { void wash(Runnable done); }",
        "interface QuickBay extends Bay {}",
        "class TunnelBay implements QuickBay { public void wash(Runnable done) { done.run(); } }",
        "class HandBay implements QuickBay { public void wash(Runnable done) { done.run(); } }",
        "class Garage {",
        "  private Bay bay;",
        "  private QuickBay quick;",
        "  void open() { bay.wash(this::sweep); }",
        "  void quickly() { quick.wash(this::shine); }",
        "  void sweep() {}",
        "  void shine() {}",
        "}",
        ...wide,
        "",
      ].join("\n"),
    })).toEqual(["HandBay.wash@5 -> Garage.shine", "TunnelBay.wash@4 -> Garage.shine"]);
  });

  it("Python: a keyword argument by the method's own parameter of that name, wherever it stands", async () => {
    expect(await flowsOf({
      "bay.py": [
        "from abc import ABC, abstractmethod",
        "",
        "class Bay(ABC):",
        "    @abstractmethod",
        "    def wash(self, car, done):",
        "        ...",
        "",
        "class TunnelBay(Bay):",
        "    def wash(self, car, soap=None, done=None):",
        "        soap()",
        "        done()",
        "",
        "class HandBay(Bay):",
        "    def wash(self, car, done):",
        "        done()",
        "",
        "class Garage:",
        "    def __init__(self, bay: Bay) -> None:",
        "        self.bay = bay",
        "",
        "    def open(self) -> None:",
        "        self.bay.wash(1, done=sweep)",
        "",
        "def sweep():",
        "    pass",
        "",
      ].join("\n"),
    })).toEqual(["HandBay.wash@15 -> sweep", "TunnelBay.wash@11 -> sweep"]);
  });

  const bay = (name: string): string => `export class ${name} implements Bay {\n  wash(done: () => void): void {\n    done();\n  }\n}\n`;
  const requirement = "export interface Bay {\n  wash(done: () => void): void;\n}\n";

  it("a requirement implemented by many methods hands it to none", async () => {
    const garage = "import { Bay } from \"./bay\";\nfunction sweep(): void {}\nexport function open(bay: Bay): void {\n  bay.wash(sweep);\n}\n";
    const bays = (count: number): string => requirement + Array.from({ length: count }, (_, i) => bay(`Bay${i}`)).join("");
    expect(await flowsOf({ "bay.ts": bays(8), "garage.ts": garage })).toHaveLength(8);
    expect(await flowsOf({ "bay.ts": bays(9), "garage.ts": garage })).toEqual([]);
  });

  it("a parameter that overflows with what the interface's callers hand it keeps what its own callers gave it", async () => {
    const crews = Array.from({ length: 40 }, (_, i) => `function crew${i}(): void {}\nexport function shift${i}(bay: Bay): void {\n  bay.wash(crew${i});\n}\n`).join("");
    expect(await flowsOf({
      "bay.ts": requirement + bay("TunnelBay") + bay("HandBay"),
      "garage.ts": `import { TunnelBay, type Bay } from "./bay";\n${crews}function lock(): void {}\nexport function close(bay: TunnelBay): void {\n  bay.wash(lock);\n}\n`,
    })).toEqual(["TunnelBay.wash@6 -> lock"]);
  });
});
