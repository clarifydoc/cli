import { describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";

const analyze = (src: string, filePath = "test/models/car_test.rb") => extractWithRegex(src.replace(/^\n/, ""), filePath, "ruby");

const src = `
require "test_helper"

class CarTest < ActiveSupport::TestCase
  setup do
    @car = Car.build
  end

  test "parks the car" do
    Garage.rank(@car)
    assert_equal 1, Car.count
  end

  test "a one liner" do Car.wash end

  def build_car
    Car.make(name: "x")
  end
end
`;

describe("Rails test blocks as functions", () => {
  it("makes each test block a case named by its title and setup a hook, with the calls of its own lines", () => {
    const cls = analyze(src).classes[0]!;
    const rows = cls.methods.map((m) => [m.name, m.testCase?.kind, m.testCase ? m.calls.map((c) => c.name) : []]);
    expect(rows).toEqual([
      ["build_car", undefined, []],
      ["setup", "hook", ["Car.build"]],
      ["parks the car", "case", ["Garage.rank", "Car.count"]],
      ["a one liner", "case", ["Car.wash"]],
    ]);
    expect(cls.methods[2]).toMatchObject({ line: 8, endLine: 11, testCase: { title: "parks the car", path: [], kind: "case" } });
  });

  it("reads a test class by its superclass outside a test folder, and a parenthesised title", () => {
    const a = analyze(`
class RaceTest < ActionDispatch::IntegrationTest
  test("starts the race") do
    Race.start
  end
end
`, "lib/race_checks.rb");
    expect(a.classes[0]!.methods.map((m) => [m.name, m.testCase?.kind])).toEqual([["starts the race", "case"]]);
  });

  it("reads no test from production code: a test call inside a method, or in a plain class", () => {
    const a = analyze(`
class Garage
  def open
    test "x" do
      Car.new
    end
  end

  test "y" do
    Car.new
  end
end
`, "app/models/garage.rb");
    expect(a.classes[0]!.methods.map((m) => m.testCase)).toEqual([undefined]);
  });

  it("names a title written twice in a class for its line", () => {
    const a = analyze(`
class CarTest < ActiveSupport::TestCase
  test "dup" do
    Car.wash
  end

  test "dup" do
    Car.wax
  end
end
`);
    expect(a.classes[0]!.methods.map((m) => m.name)).toEqual(["dup", "dup at line 6"]);
  });
});

describe("Rails test blocks: what setup assigns types the cases", () => {
  const typed = `
class ClubTest < LeagueTestCase
  setup do
    @club = Club.create(name: "x")
    @garage = garages(:main)
    @kickoff = kickoffs(:first)
  end

  test "signs" do
    @club.sign("a")
    player = players(:ann)
    player.sell
    @kickoff = Kickoff.new
  end
end
`;
  it("hands the instance variables of a setup block to each case that does not assign them, and reads a fixture accessor as a find", () => {
    const cls = analyze(typed).classes[0]!;
    const by = (n: string) => cls.methods.find((m) => m.name === n)!;
    const types = (n: string) => by(n).localTypes!.map((l) => `${l.name}:${l.field ? "@" : ""}${l.from ?? l.type}`);
    expect(types("setup")).toEqual(["club:@Club.create()", "garage:@Garage.find()", "kickoff:@Kickoff.find()"]);
    expect(types("signs")).toEqual(["player:Player.find()", "kickoff:@Kickoff", "club:@Club.create()", "garage:@Garage.find()"]);
  });

  it("reads no fixture accessor that is not a whole assignment with one symbol, or one that is no plural", () => {
    const cls = analyze(`
class ClubTest < LeagueTestCase
  test "x" do
    a = clubs(:one).name
    b = staff(:one)
    c = clubs(:one, :two)
  end
end
`).classes[0]!;
    expect(cls.methods[0]!.localTypes ?? []).toEqual([]);
  });
});
