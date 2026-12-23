import { beforeAll, describe, expect, it } from "vitest";
import { loadScalaReader } from "./tree-sitter.js";
import { scalaHandedArguments, scalaOverloadTypeKey, scalaResultNeverApplied, scalaResultTakes } from "./arg-kinds.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { awaitedType } from "../../shared/awaited-type.js";
import type { ParsedStructure } from "../../../types/language-plugin.js";

let readScala: (source: string) => ParsedStructure;
beforeAll(async () => {
  readScala = await loadScalaReader();
});

const callsOf = (body: string) => readScala(`object A {\n  def f() = {\n${body}\n  }\n}\n`).functions[0]!.calls;

describe("Scala overload type keys", () => {
  it("folds value types, top types, generics and function types", () => {
    expect(scalaOverloadTypeKey("String")).toBe("string");
    expect(scalaOverloadTypeKey("scala.Int")).toBe("int");
    expect(scalaOverloadTypeKey("Any")).toBe("object");
    expect(scalaOverloadTypeKey("=> Unit")).toBe("object");
    expect(scalaOverloadTypeKey("Either[Throwable, _]")).toBe("Either");
    expect(scalaOverloadTypeKey("Club.Id")).toBe("Id");
    expect(scalaOverloadTypeKey("Player*")).toBe("Player");
    expect(scalaOverloadTypeKey("=> Int")).toBe("int");
    expect(scalaOverloadTypeKey("Club => Unit")).toBe("->1:void");
    expect(scalaOverloadTypeKey("(Club, Match) => Int")).toBe("->2:value");
    expect(scalaOverloadTypeKey("() => String")).toBe("->0:value");
    expect(scalaOverloadTypeKey("Map[String, Club => Int]")).toBe("Map");
    expect(scalaOverloadTypeKey("->1:value")).toBe("->1:value");
  });
});

describe("Scala call arguments", () => {
  const argsOf = (call: string) => {
    const read = callsOf(`    ${call}`).find((c) => c.name.endsWith("go"));
    return read?.argCount === undefined ? undefined : { argCount: read.argCount, ...(read.argLists ? { argLists: read.argLists } : {}), ...(read.passesContext ? { passesContext: true } : {}), ...(read.argKinds ? { argKinds: read.argKinds } : {}) };
  };

  it("states the count and the kind of each argument", () => {
    expect(argsOf(`Referee.go(res, "msg", 3, 4L, 1.5, true, null, new Club(1), x => 1)`)).toEqual({
      argCount: 9,
      argKinds: ["@res", "string", "int", "long", "double", "boolean", "null", "Club", "->1"],
    });
    expect(argsOf("Referee.go()")).toEqual({ argCount: 0 });
    expect(argsOf("Referee.go(Club(1), 2 + 3)")).toEqual({ argCount: 2, argKinds: ["+Club", "?"] });
  });

  it("states a standard collection's application as that collection, any other capitalised application as `+Name`", () => {
    expect(argsOf("Referee.go(List(a, b), Seq(a), Vector.empty, Club(1))")).toEqual({ argCount: 4, argKinds: ["List", "Seq", ".Vector.empty", "+Club"] });
  });

  it("states a member access or call chain as `.chain`, and Some, None and parseFrom by their type", () => {
    expect(argsOf("Referee.go(c.id, club.name(), league.find(id).club)")).toEqual({
      argCount: 3,
      argKinds: [".c.id", ".club.name()", ".league.find(id).club"],
    });
    expect(argsOf("Referee.go(Some(x), None, Proto.Club.parseFrom(bytes), count(c.id))")).toEqual({
      argCount: 4,
      argKinds: ["Option", "Option", "Club", ".count(c.id)"],
    });
    // A chain that hands on a lambda, and a for-comprehension, state their calls with empty lists.
    expect(argsOf("Referee.go(xs.map(x => x.id), for { c <- league.find(1) } yield c)")).toEqual({ argCount: 2, argKinds: [".xs.map()", ".league.find().map()"] });
    // A chain on a literal, a second list handed to the result and an operator are no chain from a name.
    expect(argsOf("Referee.go(\"a\".length, xs.map(x => x.id)(k), a + b)")).toEqual({ argCount: 3 });
  });

  it("scopes a call with a variable argument by the case clause it sits in", () => {
    const calls = readScala("object A {\n  def f(x: Any) = x match {\n    case 1 => go(res)\n    case 2 => go(res)\n  }\n}\n").functions[0]!.calls.filter((c) => c.name === "go");
    expect(calls.map((c) => c.line)).toEqual([3, 4]);
  });

  it("states the first parameter list of a curried call, and a block as one argument", () => {
    expect(argsOf("Referee.go(a)(b)")).toEqual({ argCount: 1, argLists: 2, passesContext: true, argKinds: ["@a"] });
    expect(argsOf('Referee.go(a)(b, "late")')).toEqual({ argCount: 1, argLists: 2, argKinds: ["@a"] });
    expect(argsOf("Referee.go(a, 1) { b }")).toEqual({ argCount: 2, argLists: 2, argKinds: ["@a", "int"] });
    expect(argsOf("Referee.go { x => 1 }")).toEqual({ argCount: 1, argKinds: ["->1"] });
    expect(argsOf("Referee.go { (x, y) => 1 }")).toEqual({ argCount: 1, argKinds: ["->2"] });
    // A `case` block may fill a function of several parameters; a block of statements says nothing of its value.
    expect(argsOf("Referee.go { case (x, y) => 1 }")).toEqual({ argCount: 1, argKinds: ["->"] });
    expect(argsOf("Referee.go { b(); c }")).toEqual({ argCount: 1 });
    expect(argsOf("Referee.go { b }")).toEqual({ argCount: 1, argKinds: ["@b"] });
    expect(argsOf('Referee.go { "late" }')).toEqual({ argCount: 1, argKinds: ["string"] });
  });

  it("counts no list written `(using …)`, and states the count where one is", () => {
    expect(argsOf("Referee.go(a)(using b)")).toEqual({ argCount: 1, argLists: 1, argKinds: ["@a"] });
    expect(argsOf("Referee.go(a)(b)(using c)")).toEqual({ argCount: 1, argLists: 2, passesContext: true, argKinds: ["@a"] });
  });

  it("states a standard interpolated string as a string, another interpolator's result as unknown", () => {
    expect(argsOf('Referee.go(s"a $b", f"$c%2d", raw"d", sql"select $e")')).toEqual({ argCount: 4, argKinds: ["string", "string", "string", "?"] });
  });

  it("states a spread as `*`", () => {
    expect(argsOf("Referee.go(xs: _*)")).toEqual({ argCount: 1, argKinds: ["*"] });
    expect(argsOf("Referee.go(a, xs*)")).toEqual({ argCount: 2, argKinds: ["@a", "*"] });
  });

  it("states none for a capitalised callee (a construction or `apply`)", () => {
    expect(callsOf("    Club(1)").find((c) => c.name === "Club")?.argCount).toBeUndefined();
  });
});

describe("Scala declared results", () => {
  const resultOf = (src: string) => extractWithRegex(`object Garage {\n  ${src}\n}\n`, "A.scala", "scala").classes[0]!.methods[0]!.returnType;

  it("reads a function type whole, not the parameter it takes", () => {
    expect(resultOf("def wash: Car => Unit = c => ()")).toBe("Car => Unit");
    expect(resultOf("def wash(n: Int): (Car, Int) => Int = (c, k) => k")).toBe("(Car, Int) => Int");
    expect(resultOf("def wash(n: Int): List[Car] = Nil")).toBe("List[Car]");
    expect(resultOf("def wash(n: Int): Unit { }")).toBe("Unit");
  });

  it("knows the results no argument list can be handed to", () => {
    expect(["Unit", "scala.Int", "Option[Car]", "Future[Car => Int]", "(Car, Int)"].map(scalaResultNeverApplied)).toEqual([true, true, true, true, true]);
    expect(["Car => Unit", "() => Unit", "(Car, Int) => Unit", "List[Car]", "String", "Car"].map(scalaResultNeverApplied)).toEqual([false, false, false, false, false, false]);
  });

  it("knows the results that take only an index", () => {
    expect(["String", "List[Car]", "scala.collection.Seq[Car]", "Vector[Int]"].map(scalaResultTakes)).toEqual([["Int"], ["Int"], ["Int"], ["Int"]]);
    expect(["Map[String, Car]", "Set[Car]", "Car", "List[Car] => Int", "(List[Car], Int)"].map(scalaResultTakes)).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("Scala parameter lists", () => {
  it("counts the lists a name declared twice takes, a context list stated apart", () => {
    const src = "object Garage {\n  def wash(c: Car)(n: Int): Unit = ()\n  def wash(c: Van)(/* kept */ implicit k: Kit): Unit = ()\n  def wash(a: Int) /* (b) */ (b: Int)(using k: Kit): Unit = ()\n  def lone(a: Int)(b: Int): Unit = ()\n}\n";
    expect(extractWithRegex(src, "A.scala", "scala").classes[0]!.methods.map((m) => [m.name, m.paramLists, m.contextList])).toEqual([
      ["wash", 2, undefined], ["wash", undefined, true], ["wash", 2, true], ["lone", undefined, undefined],
    ]);
  });

  const paramsOf = (src: string) => extractWithRegex(src, "A.scala", "scala").classes[0]!.methods.map((m) => [m.name, m.params.map((p) => `${p.name}${p.variadic ? "*" : ""}`)]);

  it("reads no parameters for a def with no list, whatever call its body makes (real-repo FP)", () => {
    const src = "object Garage {\n  def tempDir = Garage.tempDir(base)\n  def tempDir(base: String): String = base\n  def open[T: Tag](car: Car): T = x\n  def wash(cars: Car*) = 1\n}\n";
    expect(paramsOf(src)).toEqual([["tempDir", []], ["tempDir", ["base"]], ["open", ["car"]], ["wash", ["cars*"]]]);
  });
});

describe("awaitedType with bracketed type arguments", () => {
  it("takes the first argument of an async wrapper the language names", () => {
    expect(awaitedType("F[TransferResult]", ["F", "Future"])).toBe("TransferResult");
    expect(awaitedType("Future[Map[String, Club]]", ["Future"])).toBe("Map[String, Club]");
    expect(awaitedType("Option[Club]", ["Future"])).toBe("Option[Club]");
    expect(awaitedType("Task<Club[]>", ["Task"])).toBe("Club[]");
  });
});

describe("Scala arguments a lambda or a case clause binds", () => {
  const passed = (body: string) => callsOf(body).filter((c) => c.name.endsWith("row")).map((c) => ({ kinds: c.argKinds, from: c.argFrom, rebound: c.reboundArgs }));

  it("states the type written beside the name, one row per case", () => {
    expect(passed(`    entry match {
      case p: Player => row(p)
      case r: league.Referee => row(r)
      case Some(c: Club) => row(c)
    }
    each((g: Goal) => row(g))`)).toEqual([
      { kinds: ["?"], from: [{ at: 0, type: "Player" }] },
      { kinds: ["?"], from: [{ at: 0, type: "league.Referee" }] },
      { kinds: ["?"], from: [{ at: 0, type: "Club" }] },
      { kinds: ["?"], from: [{ at: 0, type: "Goal" }] },
    ]);
  });

  it("states what an operator of the receiver hands the one parameter", () => {
    expect(passed(`    store.captain(id).map(p => row(p))`)).toEqual([{ kinds: ["?"], from: [{ at: 0, from: "store.captain()", element: true }] }]);
    expect(passed(`    squad.foreach { p =>
      row(p)
    }`)).toEqual([{ kinds: ["?"], from: [{ at: 0, from: "squad", element: true }] }]);
  });

  it("keeps the argument unknown for a pattern, a second parameter, another method and a receiver a lambda binds", () => {
    for (const body of [
      `    squad.map { case (a, p) => row(p) }`,
      `    squad.foldLeft(0)((a, p) => row(p))`,
      `    squad.use(p => row(p))`,
      `    clubs.map(squad => squad.map(p => row(p)))`,
      `    each { case p: { def name: String } => row(p) }`,
    ]) expect(passed(body)).toEqual([{ kinds: ["@p"], rebound: [0] }]);
  });

  it("leaves a name bound again inside the lambda to that binding", () => {
    expect(passed(`    squad.map { p =>
      val p = referee()
      row(p)
    }`)).toEqual([{ kinds: ["@p"] }]);
  });

  it("states what a library type's operators hand on", () => {
    expect(scalaHandedArguments("Option[Club]")).toEqual(["Club"]);
    expect(scalaHandedArguments("Either[Throwable, List[Club]]")).toEqual(["List[Club]"]);
    expect(scalaHandedArguments("fs2.Stream[IO, Club]")).toEqual(["Club"]);
    expect(scalaHandedArguments("F[Club]")).toEqual(["Club"]);
    for (const type of ["Map[String, Club]", "Box[Club]", "Club", "Option"]) expect(scalaHandedArguments(type)).toBeNull();
  });
});
