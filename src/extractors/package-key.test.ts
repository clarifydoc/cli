import { describe, it, expect } from "vitest";
import { sharedFacts } from "../core/plugin-facts.js";
import type { PackageEcosystem } from "../types/analysis.js";
import { packageKeyOf, PACKAGE_MANAGERS, packageMatchingFor } from "./registry.js";

describe("packageKeyOf", () => {
  it("keys a name the way its ecosystem compares names", () => {
    expect(packageKeyOf("pypi", "Club_Stats")).toBe(packageKeyOf("pypi", "club-stats"));
    expect(packageKeyOf("cargo", "league_core")).toBe("league-core");
    expect(packageKeyOf("npm", "@league/Ui")).toBe("@league/ui");
  });

  // The linker compares every declared package by this key, an import under a longer path (`prefixMatch`) too: a prefix
  // compares with the name in lower case, so an ecosystem that folds more would need a rule of its own.
  it("is the lower case wherever an import may go on below the name", () => {
    const prefixed = PACKAGE_MANAGERS.filter((spec) => spec.prefixMatch);
    expect(prefixed.length).toBeGreaterThan(5);
    expect(prefixed.filter((spec) => spec.packageKey).map((spec) => spec.ecosystem)).toEqual([]);
  });

  it("is compared with an import only in an ecosystem that reads one off it", () => {
    const ecosystems = [...new Set(PACKAGE_MANAGERS.map((spec) => spec.ecosystem))];
    expect([...sharedFacts.ecosystemsWithImportKey].sort()).toEqual(ecosystems.filter((ecosystem) => packageMatchingFor(ecosystem)?.importKey).sort());
    expect(["npm", "pypi", "go"].map((ecosystem) => sharedFacts.ecosystemsWithImportKey.has(ecosystem as PackageEcosystem))).toEqual([true, true, true]);
    expect(["maven", "gradle"].map((ecosystem) => sharedFacts.ecosystemsWithImportKey.has(ecosystem as PackageEcosystem))).toEqual([false, false]);
  });
});
