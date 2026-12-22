import { describe, it, expect } from "vitest";
import { argumentChain, scalaLibraryMemberResult } from "./value-chains.js";
import { extractScalaLocalTypes } from "./di.js";

describe("argumentChain", () => {
  it("reads calls on calls with empty lists, over lines, type arguments and blocks dropped", () => {
    expect(argumentChain("RClub.find(id).map(c => c.name)")).toBe("RClub.find().map()");
    expect(argumentChain("RClub\n  .find[Club](id)\n  .map { c => c.name }\n  .size")).toBe("RClub.find().map().size");
  });

  it("reads a for-comprehension as its first generator mapped, or flat-mapped where others follow", () => {
    expect(argumentChain("for {\n  n <- RClub.remove(id)\n} yield n")).toBe("RClub.remove().map()");
    expect(argumentChain("for (n <- RClub.remove(id) if n > 0) yield n")).toBe("RClub.remove().map()");
    expect(argumentChain("for {\n  c <- RClub.find(id).map(_.kits)\n  n <- RKit.count(c)\n} yield n")).toBe("RClub.find().map().flatMap()");
  });

  it("reads a traverse over a lambda as the lambda's own effect", () => {
    expect(argumentChain("ids.traverse(id => RClub.remove(id))")).toBe("ids.traverse(=>RClub.remove())");
    expect(argumentChain("clubs.traverse(club => club.save(1))")).toBe("clubs.traverse()");
  });

  it("reads nothing where the value is more than one chain", () => {
    for (const code of [
      "RClub.find(id)(session)", "RClub.remove(1) + RClub.remove(2)", "new Club(1).save(2)", "if (a) b.c(1) else d.e(2)", "\"x\".trim()",
      "for (n <- RClub.remove(id)) println(n)", "for {\n  n <- RClub.remove(1) ++ RClub.remove(2)\n} yield n",
      "for {\n  n <- RClub.remove(1)\n    ++ RClub.remove(2)\n} yield n", "for {\n  n <- 1\n} yield n", "club.save(1) /* later */",
    ]) expect(argumentChain(code), code).toBeNull();
  });
});

describe("a local stated by a chain that keeps its wrapper", () => {
  const locals = (...lines: string[]) => extractScalaLocalTypes(lines, { name: "f" }).map((l) => `${l.name} ${l.type || l.from}`);

  it("states a for-comprehension and a mapped call, wrapped over lines or not", () => {
    expect(locals("val io = for {", "  n <- RClub.remove(id)", "  m <- RClub.remove(n)", "} yield m", "archive.run(io)")).toContain("io RClub.remove().flatMap()");
    expect(locals("val io = RClub.find(id).map(_.name)")).toEqual(["io RClub.find().map()"]);
    expect(locals("val io =", "  RClub", "    .find(id) // the club", "    .map(c => c.name)", "", "archive.run(io)")).toEqual(["io RClub.find().map()"]);
  });

  it("states nothing where the value goes on, or its last call says nothing of the wrapper", () => {
    expect(locals("val io = RClub.remove(1).map(f) ++ rest")).toEqual([]);
    expect(locals("val io = RClub.remove(1).map(f)", "  ++ rest")).toEqual([]);
    expect(locals("val io = RClub.find(1).fold(a)")).toEqual([]);
    expect(locals("val io = (for { n <- RClub.remove(1) } yield n).size")).toEqual([]);
    expect(locals("val total")).toEqual([]);
  });

  it("drops a name two branches bind by different chains, and one the body also calls", () => {
    expect(locals("val io = RClub.find(1).map(f)", "val io = RClub.all(1).map(f)")).toEqual([]);
    expect(locals("val pick = RClub.find(1).map(f)", "pick(2)")).toEqual([]);
  });

  it("keeps a declared type, on the declaration line only", () => {
    expect(locals("val club: Club = RClub.find(1).map(f)")).toEqual(["club Club"]);
  });
});

describe("scalaLibraryMemberResult", () => {
  it("keeps the wrapper of a mapped effect, stream or collection", () => {
    expect(scalaLibraryMemberResult("ConnectionIO[Option[Club]]", "map")).toBe("ConnectionIO[_]");
    expect(scalaLibraryMemberResult("F[Club]", "flatMap")).toBe("F[_]");
    expect(scalaLibraryMemberResult("fs2.Stream[ConnectionIO, Club]", "evalMap")).toBe("fs2.Stream[ConnectionIO, _]");
    expect(scalaLibraryMemberResult("List[Club]", "take")).toBe("List[_]");
  });

  it("opens a transformer, a compiled stream and an attempt", () => {
    expect(scalaLibraryMemberResult("OptionT[ConnectionIO, Club]", "value")).toBe("ConnectionIO[_]");
    expect(scalaLibraryMemberResult("Stream[ConnectionIO, Club]", "compile")).toBe("CompileOps[ConnectionIO, _]");
    expect(scalaLibraryMemberResult("CompileOps[ConnectionIO, _]", "toList")).toBe("ConnectionIO[_]");
    expect(scalaLibraryMemberResult("F[Club]", "attempt")).toBe("F[Either[Throwable, Club]]");
  });

  it("states nothing for a member that may give another type", () => {
    for (const [type, member] of [
      ["Option[Club]", "flatMap"], ["Option[Club]", "take"], ["Map[String, Club]", "map"], ["TableQuery[Clubs]", "map"], ["String", "map"],
      ["ConnectionIO[Club]", "fold"], ["EitherT[[X] =>> F[X], Err, Club]", "value"], ["Stream[Pure, Int]", "nope"], ["CompileOps[Pure, _]", "toList"],
    ] as const) expect(scalaLibraryMemberResult(type, member), `${type}.${member}`).toBeNull();
  });
});
