import { describe, it, expect } from "vitest";
import { cargoPackageManager } from "./package-manifests.js";

const manifest = cargoPackageManager.manifests[0]!;
const member = ['[package]', 'name = "league-engine"', '[dependencies]', 'serde = "1"'].join("\n");
const lock = ['version = 3', '', '[[package]]', 'name = "serde"', 'version = "1.0.200"', ''].join("\n");

async function lockedIn(below: string, root: string, files: Record<string, string> = { "Cargo.lock": lock }): Promise<string | null> {
  const pkgs = await manifest.parse(member, {
    declaredIn: `${below}/Cargo.toml`,
    path: "Cargo.toml",
    readSibling: async () => null,
    ancestors: () => [{ below, read: async (n) => (n === "Cargo.toml" ? root : files[n] ?? null), memo: (_key, build) => build() }],
  });
  return pkgs[0]?.resolvedVersion ?? null;
}

describe("a Cargo workspace member's lock", () => {
  it("reads the root Cargo.lock for a member the globs cover", async () => {
    expect(await lockedIn("crates/engine", '[workspace]\nmembers = ["crates/*"]\n')).toBe("1.0.200");
    expect(await lockedIn("crates/engine", '[workspace]\nmembers = [\n  "crates/engine",\n  "crates/club",\n]\n')).toBe("1.0.200");
  });

  it("leaves a directory outside the members, an excluded one or a root without a workspace unresolved", async () => {
    expect(await lockedIn("tools/engine", '[workspace]\nmembers = ["crates/*"]\n')).toBeNull();
    expect(await lockedIn("crates/engine", '[workspace]\nmembers = ["crates/*"]\nexclude = ["crates/engine"]\n')).toBeNull();
    expect(await lockedIn("crates/engine", '[package]\nname = "league"\n')).toBeNull();
    expect(await lockedIn("crates/engine", '[workspace]\nmembers = ["crates/*"]\n', {})).toBeNull();
  });
});
