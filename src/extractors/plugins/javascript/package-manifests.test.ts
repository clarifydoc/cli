import { describe, it, expect } from "vitest";
import { npmPackageManager } from "./package-manifests.js";

const manifest = npmPackageManager.manifests[0]!;
const member = JSON.stringify({ name: "league-engine", dependencies: { express: "^4.0.0" } });

/** The member's `express` locked version, with `files` the workspace root's files (the member has none beside it). */
async function lockedIn(below: string, files: Record<string, string>): Promise<string | null> {
  const pkgs = await manifest.parse(member, {
    declaredIn: `${below}/package.json`,
    path: "package.json",
    readSibling: async () => null,
    ancestors: () => [{ below, read: async (n) => files[n] ?? null, memo: (_key, build) => build() }],
  });
  return pkgs[0]?.resolvedVersion ?? null;
}

const npmRoot = { "package.json": JSON.stringify({ name: "league", workspaces: ["packages/*"] }) };
const npmLock = JSON.stringify({
  lockfileVersion: 3,
  packages: { "": {}, "node_modules/express": { version: "4.18.2" }, "packages/engine/node_modules/express": { version: "4.19.0" } },
});
const pnpmLock = [
  "lockfileVersion: '9.0'",
  "",
  "importers:",
  "",
  "  .:",
  "    dependencies:",
  "      express:",
  "        specifier: ^5.0.0",
  "        version: 5.0.0",
  "",
  "  packages/engine:",
  "    dependencies:",
  "      express:",
  "        specifier: ^4.0.0",
  "        version: 4.18.2(supports-color@8.1.1)",
  "",
].join("\n");

describe("a workspace member's lock", () => {
  it("reads the npm root lock, the member's own nested copy first", async () => {
    expect(await lockedIn("packages/other", { ...npmRoot, "package-lock.json": npmLock })).toBe("4.18.2");
    const hoisted = JSON.stringify({ lockfileVersion: 3, packages: { "": {}, "node_modules/express": { version: "4.18.2" } } });
    expect(await lockedIn("packages/engine", { ...npmRoot, "package-lock.json": hoisted })).toBe("4.18.2");
    expect(await lockedIn("packages/engine", { ...npmRoot, "package-lock.json": npmLock })).toBe("4.19.0");
  });

  it("reads the member's importer of a pnpm root lock, not the root's", async () => {
    const pnpm = { "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n', "pnpm-lock.yaml": pnpmLock };
    expect(await lockedIn("packages/engine", pnpm)).toBe("4.18.2");
  });

  it("leaves a directory outside the workspace globs, an excluded one or a root without workspaces unresolved", async () => {
    expect(await lockedIn("tools/engine", { ...npmRoot, "package-lock.json": npmLock })).toBeNull();
    expect(await lockedIn("packages/engine", { "package.json": JSON.stringify({ name: "league", workspaces: ["packages/*", "!packages/engine"] }), "package-lock.json": npmLock })).toBeNull();
    expect(await lockedIn("packages/engine", { "package.json": JSON.stringify({ name: "league" }), "package-lock.json": npmLock })).toBeNull();
  });
});
