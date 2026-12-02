import { describe, it, expect } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { discoverFiles } from "./file-discovery.js";
import { summarizeUnreadCode, unreadCodeLine } from "./unread-code.js";
import { EXTENSION_TO_LANGUAGE, UNCLAIMED_CODE_EXTENSIONS } from "../extractors/registry.js";

describe("code no plugin reads", () => {
  it("is never an extension a plugin claims", () => {
    for (const ext of UNCLAIMED_CODE_EXTENSIONS.keys()) expect(EXTENSION_TO_LANGUAGE[ext]).toBeUndefined();
    expect(UNCLAIMED_CODE_EXTENSIONS.get(".gd")).toBe("GDScript");
    expect(UNCLAIMED_CODE_EXTENSIONS.has(".ts")).toBe(false);
  });

  it("counts unread code by extension from paths, leaving out vendored roots, ignored folders and claimed files", async () => {
    const root = await mkdtemp(join(tmpdir(), "cd-unread-"));
    try {
      const files: Record<string, string> = {
        "contracts/Match.gd": "class_name Match",
        "contracts/Club.gd": "class_name Club",
        "contracts/Match.ts": "export const match = 1;",
        "ui/Player.purs": "module Player where",
        "third_party/lib/Engine.gd": "class_name Engine",
        "node_modules/pkg/Car.ada": "procedure Car is begin null; end Car;",
        "garage/car.ada": "procedure Car is begin null; end Car;",
        "ignored/Referee.gd": "class_name Referee",
        "data/readme.txt": "{}",
        ".clarifydocignore": "ignored/\n",
      };
      for (const [path, text] of Object.entries(files)) {
        await mkdir(join(root, path, ".."), { recursive: true });
        await writeFile(join(root, path), text);
      }
      const found = await discoverFiles(root);
      expect(found.files.map((f) => f.relativePath)).toEqual(["contracts/Match.ts"]);
      const unread = summarizeUnreadCode(found.unreadCode);
      expect(unread.map((u) => `${u.extension}:${u.files}`)).toEqual([".gd:2", ".ada:1", ".purs:1"]);
      expect(unread[0]!.examples).toEqual(["contracts/Club.gd", "contracts/Match.gd"]);
      expect(unreadCodeLine(unread)).toBe("4 code files no plugin reads, so they are not in the map: 2 GDScript (.gd), 1 Ada (.ada), 1 PureScript (.purs)");
      expect(unreadCodeLine([])).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
