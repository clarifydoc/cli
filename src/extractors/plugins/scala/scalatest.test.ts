import { beforeAll, describe, expect, it } from "vitest";
import { loadScalaReader } from "./tree-sitter.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import type { ParsedStructure } from "../../../types/language-plugin.js";

let readScala: (source: string) => ParsedStructure;
beforeAll(async () => {
  readScala = await loadScalaReader();
});

const analyze = (src: string, path = "src/test/scala/league/ClubSpec.scala") => extractWithRegex(src, path, "scala", undefined, readScala(src));
const rows = (a: ReturnType<typeof analyze>, cls: string) =>
  a.classes.find((c) => c.name === cls)!.methods.filter((m) => m.testCase).map((m) => [m.name, m.testCase!.kind, m.testCase!.path.join("/"), m.calls.map((c) => c.name).join(",")]);

describe("ScalaTest registrations are functions of the spec", () => {
  const SRC = `import org.scalatest.flatspec.AnyFlatSpec
class ClubSpec extends AnyFlatSpec with Matchers {
  val squad = new Squad()
  before { coach.reset() }
  "A club" should "sign a player" in { squad.sign("Ann") }
  it should "release" in { squad.release("b") }
  "A club" should "skip" ignore { squad.skip() }
  def helper(x: Int) = Pitch.mow(x)
}
class WordSpecCup extends AnyWordSpec {
  "A club" when { "empty" should { "sign" in { Squad.go() } } }
}
class SuiteCup extends AnyFunSuite {
  test("a") { Squad.a() }
  test("b", Slow) { Squad.b() }
}
class SpecCup extends AnyFunSpec {
  describe("club") { it("signs") { Squad.c() } }
}
class FreeCup extends AnyFreeSpec {
  "A club" - { "signs" in { Squad.d() } }
}
class FirstSpec extends AnyFlatSpec {
  it should "roundtrip" in { Codec.run() }
  behavior of "a club"
  it must "sign" in { Squad.f() }
}
class Fixture {
  "a club" should "sign" in { Squad.e() }
}
`;
  it("names each case by its title path with its own calls; hooks are marked, a helper stays a plain method", () => {
    const a = analyze(SRC);
    expect(rows(a, "ClubSpec")).toEqual([
      ["before", "hook", "ClubSpec", "coach.reset"],
      ["A club should sign a player", "case", "ClubSpec", "squad.sign"],
      ["A club should release", "case", "ClubSpec", "squad.release"],
      ["A club should skip", "case", "ClubSpec", "squad.skip"],
    ]);
    expect(a.classes.find((c) => c.name === "ClubSpec")!.methods.find((m) => m.name === "helper")!.testCase).toBeUndefined();
    expect(rows(a, "WordSpecCup")).toEqual([["A club when › empty should › sign", "case", "WordSpecCup/A club when/empty should", "Squad.go"]]);
    expect(rows(a, "SuiteCup").map((r) => [r[0], r[3]])).toEqual([["a", "Squad.a"], ["b", "Squad.b"]]);
    expect(rows(a, "SpecCup")).toEqual([["club › signs", "case", "SpecCup/club", "Squad.c"]]);
    expect(rows(a, "FirstSpec").map((r) => r[0])).toEqual(["it should roundtrip", "a club must sign"]);
    expect(rows(a, "FreeCup")).toEqual([["A club › signs", "case", "FreeCup/A club", "Squad.d"]]);
  });

  it("leaves an `in { }` outside a spec class, and a spec of a file without ScalaTest, alone", () => {
    const a = analyze(SRC);
    expect(a.classes.find((c) => c.name === "Fixture")!.methods.some((m) => m.testCase)).toBe(false);
    const bare = analyze(SRC.replace("org.scalatest", "org.example"));
    expect(bare.classes.flatMap((c) => c.methods).some((m) => m.testCase)).toBe(false);
  });
});
