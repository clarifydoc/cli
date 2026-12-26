import { describe, expect, it } from "vitest";
import type { ExternalPackage } from "../types/analysis.js";
import type { SubProject } from "../types/analysis.js";
import { outsidePackageImports, packageKeysIn, packageNamesOf } from "./outside-packages.js";
import { packageKeysOf } from "./plugin-facts.js";
import { linkProject } from "./symbol-linker.js";

const npm = (name: string, local?: string): ExternalPackage => ({ name, ecosystem: "npm", scope: "runtime", manifests: ["package.json"], ...(local ? { local } : {}) }) as unknown as ExternalPackage;

describe("outsidePackageImports", () => {
  it("answers from the names alone, sent as JSON", () => {
    // `@league/kit` is declared as a published package and is a folder of the repository too.
    const names = packageNamesOf([npm("squad-kit"), npm("@league/kit"), npm("@league/standings", "packages/standings")], new Set(["@league/kit"]));
    expect(names).toEqual({ declared: [{ ecosystem: "npm", name: "squad-kit" }, { ecosystem: "npm", name: "@league/kit" }], workspaceNames: ["@league/kit"] });
    const outside = outsidePackageImports(JSON.parse(JSON.stringify(names)), packageKeysIn(JSON.parse(JSON.stringify(packageKeysOf([], names.declared)))));
    expect(["squad-kit", "squad-kit/roster", " squad-kit "].map((source) => outside(source, "typescript"))).toEqual([true, true, true]);
    expect(["@league/kit", "@league/kit/roster", "@league/standings", "./squad-kit", "match-kit"].map((source) => outside(source, "typescript"))).toEqual([false, false, false, false, false]);
    expect(outside("squad-kit", "java")).toBe(false);
  });

  it("compares a name by its ecosystem's own form, which the rows hold", () => {
    const declared = [{ ecosystem: "pypi", name: "Club_Stats" }, { ecosystem: "cargo", name: "league_core" }] as const;
    const outside = outsidePackageImports({ declared, workspaceNames: [] }, packageKeysIn(packageKeysOf([], declared)));
    expect([outside("club_stats", "python"), outside("club_stats.table", "python"), outside("league_core::Match", "rust")]).toEqual([true, true, true]);
  });
});

describe("packageKeysOf", () => {
  const garage: SubProject = { id: "garage", name: "garage", root: "garage", kind: "python", markers: ["setup.py"], packageName: "Garage_Bays", packageEcosystem: "pypi", packages: [{ ecosystem: "npm", name: "@garage/Bays" }], requiredPackages: [{ ecosystem: "pypi", name: "wheel" }] };

  it("holds each package the sub-projects are or hold and the manifests declare, once per ecosystem", () => {
    const declared = [{ ecosystem: "pypi", name: "Garage_Bays" }, { ecosystem: "npm", name: "garage_bays" }] as const;
    expect(packageKeysOf([garage, garage], declared)).toEqual([
      { ecosystem: "pypi", name: "Garage_Bays", key: "garage-bays" },
      { ecosystem: "npm", name: "@garage/Bays", key: "@garage/bays" },
      { ecosystem: "npm", name: "garage_bays", key: "garage_bays" },
    ]);
  });

  it("is asked for no name it does not hold: that ends the run", () => {
    const keyOf = packageKeysIn(packageKeysOf([garage]));
    expect(keyOf("pypi", "Garage_Bays")).toBe("garage-bays");
    expect(() => keyOf("pypi", "Club_Stats")).toThrow('no key for the pypi package "Club_Stats"');
    expect(() => keyOf("npm", "Garage_Bays")).toThrow("no key for the npm package");
    expect(() => linkProject({ analyses: [], testDirectories: [], subProjects: [garage], packageKeys: [] })).toThrow('no key for the pypi package "Garage_Bays"');
    expect(linkProject({ analyses: [], testDirectories: [], subProjects: [garage], packageKeys: packageKeysOf([garage]) }).links).toEqual([]);
  });
});
