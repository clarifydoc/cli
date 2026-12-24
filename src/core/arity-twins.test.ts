import { describe, it, expect } from "vitest";
import { spellingOf } from "./arity-twins.js";

describe("spellingOf", () => {
  const arity = (written: string | null, name = "Outcome"): number | undefined => spellingOf(written, name)?.arity;

  it("counts the type arguments written after the class's name", () => {
    expect(arity("Outcome")).toBe(0);
    expect(arity("Outcome?")).toBe(0);
    expect(arity("Outcome<Club>?")).toBe(1);
    expect(arity("Outcome<Dictionary<string, Club>, (int, int)>")).toBe(2);
    expect(arity("Outcome<,>")).toBe(2);
    expect(arity("Outcome <Club>")).toBe(1);
  });

  it("reads the path before the name", () => {
    expect(spellingOf("League.Cup.Outcome<Club>", "Outcome")).toEqual({ arity: 1, qualifier: "League.Cup" });
    expect(spellingOf("global::League.Outcome", "Outcome")).toEqual({ arity: 0, qualifier: "League" });
  });

  it("inside another type, takes the count every mention agrees on", () => {
    expect(arity("Task<Outcome<Club>>")).toBe(1);
    expect(arity("List<Outcome>")).toBe(0);
    expect(arity("Dictionary<Outcome, Outcome<Club>>")).toBeUndefined();
    // The type itself, whatever its arguments mention.
    expect(arity("Outcome<Outcome>")).toBe(1);
  });

  it("says nothing where the text does not spell the class", () => {
    for (const written of [null, "", "Verdict<Club>", "OutcomeTable<Club>", "MyOutcome", "Outcome.Reason", "Table<Club>.Outcome", "Outcome<Club"]) expect(arity(written)).toBeUndefined();
  });
});
