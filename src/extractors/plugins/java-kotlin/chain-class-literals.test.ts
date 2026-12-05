import { describe, it, expect } from "vitest";
import { chainClassLiterals } from "./chain-class-literals.js";

describe("chainClassLiterals", () => {
  it("reads the literals of the first receiver call, one entry per argument", () => {
    expect(chainClassLiterals("registry.get(Club.class).getName")).toEqual(["Club"]);
    expect(chainClassLiterals("get(Club.class).name")).toEqual(["Club"]);
    expect(chainClassLiterals("vault.fetch(\"x\", Club.class).map(f(1, 2)).name")).toEqual([null, "Club"]);
    expect(chainClassLiterals("locator.find(Squad::class).title")).toEqual(["Squad"]);
    expect(chainClassLiterals("locator.find(Squad::class.java).title")).toEqual(["Squad"]);
  });

  it("states nothing without a receiver call, a literal, or on a construction", () => {
    expect(chainClassLiterals("registry.get(Club.class)")).toBeUndefined();
    expect(chainClassLiterals("registry.get(token).getName")).toBeUndefined();
    expect(chainClassLiterals("registry.get(other(Club.class)).getName")).toBeUndefined();
    expect(chainClassLiterals("new Registry(Club.class).get")).toBeUndefined();
    expect(chainClassLiterals("registry.getName")).toBeUndefined();
    expect(chainClassLiterals("registry.get(com.lib.Club.class).getName")).toBeUndefined();
  });
});
