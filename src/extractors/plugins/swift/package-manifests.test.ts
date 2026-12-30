import { describe, expect, it } from "vitest";
import { swiftpmPackageManager } from "./package-manifests.js";

const read = async (text: string): Promise<unknown[]> =>
  (await swiftpmPackageManager.manifests[0]!.parse(text, { declaredIn: "Package.swift" } as never)).map((p) => [p.name, p.version]);

describe("the packages of a Package.swift", () => {
  it("are read to the parenthesis that closes them, whatever calls and strings stand inside", async () => {
    expect(await read([
      "let package = Package(name: \"League\", dependencies: [",
      '  .package(url: "https://github.com/league/match-kit.git", from: "5.0.0"),',
      '  .package(url: "https://github.com/league/table-kit", .upToNextMajor(from: "1.2.0")),',
      '  .package(path: folder(of: "kits (old)"), name: "LocalKit"),',
      '  .package(url: "https://github.com/league/card-kit", .init(range(of: 1), of: (2)), from: "3.0.0"),',
      "])",
    ].join("\n"))).toEqual([["match-kit", "5.0.0"], ["table-kit", "1.2.0"], ["LocalKit", null], ["card-kit", "3.0.0"]]);
  });

  it("are read past a comment, whatever parenthesis or quote it leaves open", async () => {
    expect(await read([
      "dependencies: [",
      "  .package(",
      '    url: "https://github.com/league/match-kit.git", // the fork (see #12',
      '    from: "5.0.0"',
      "  ),",
      "  .package(",
      '    /* a 5" ball :) */',
      '    url: "https://github.com/league/table-kit",',
      '    from: "1.2.0"',
      "  ),",
      '  // .package(url: "https://github.com/league/old-kit", from: "0.9.0"),',
      '  .package(name: "CardKit", path: "kits/card"),',
      "]",
    ].join("\n"))).toEqual([["match-kit", "5.0.0"], ["table-kit", "1.2.0"], ["CardKit", null]]);
  });

  it("are none where the call is not closed", async () => {
    expect(await read(`.package(url: "https://github.com/league/match-kit"${"(a".repeat(40)}`)).toEqual([]);
  });
});
