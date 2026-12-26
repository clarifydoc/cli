import { describe, it, expect } from "vitest";
import { factsFor } from "../core/plugin-facts.js";
import { REGISTERED_LANGUAGES } from "./registry.js";

describe("testCasesAreNoLinkTarget", () => {
  it("is declared by Robot alone", () => {
    expect(REGISTERED_LANGUAGES.filter((language) => factsFor(language)!.testCasesAreNoLinkTarget)).toEqual(["robot"]);
  });
});
