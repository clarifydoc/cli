import { describe, expect, it } from "vitest";
import type { ExternalPackage } from "../types/analysis.js";
import { outsidePackageImports, packageNamesOf } from "./outside-packages.js";

const npm = (name: string, local?: string): ExternalPackage => ({ name, ecosystem: "npm", scope: "runtime", manifests: ["package.json"], ...(local ? { local } : {}) }) as unknown as ExternalPackage;

describe("outsidePackageImports", () => {
  it("answers from the names alone, sent as JSON", () => {
    // `@league/kit` is declared as a published package and is a folder of the repository too.
    const names = packageNamesOf([npm("squad-kit"), npm("@league/kit"), npm("@league/standings", "packages/standings")], new Set(["@league/kit"]));
    expect(names).toEqual({ declared: [{ ecosystem: "npm", name: "squad-kit" }, { ecosystem: "npm", name: "@league/kit" }], workspaceNames: ["@league/kit"] });
    const outside = outsidePackageImports(JSON.parse(JSON.stringify(names)));
    expect(["squad-kit", "squad-kit/roster", " squad-kit "].map((source) => outside(source, "typescript"))).toEqual([true, true, true]);
    expect(["@league/kit", "@league/kit/roster", "@league/standings", "./squad-kit", "match-kit"].map((source) => outside(source, "typescript"))).toEqual([false, false, false, false, false]);
    expect(outside("squad-kit", "java")).toBe(false);
  });
});
