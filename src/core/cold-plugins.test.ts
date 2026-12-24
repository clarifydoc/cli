import { afterAll, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";

const dir = mkdtempSync(join(tmpdir(), "clarifydoc-cold-plugins-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// Discovery takes a `.h` for C; its own text makes it Objective-C. The file read from the cache (or by a worker) brings
// that language along, and nothing loaded its plugin in this process. (real-repo crash)
it("finishes a run whose cached header is of a language discovery did not load", async () => {
  const root = join(dir, "league");
  const outputDir = join(dir, "out");
  mkdirSync(root);
  writeFileSync(join(root, "Garage.h"), "#import <Foundation/Foundation.h>\n@interface Garage : NSObject\n- (void)openDoor;\n@end\n");
  const referee = "def format(goals)\n  goals.to_s\nend\n\ndef report\n  format(3)\nend\n";
  writeFileSync(join(root, "referee.rb"), referee);
  const options = { projectRoot: root, outputDir, incremental: true, lsp: false, gitHistory: false };
  await (await import("./analyzer.js")).analyze(options);

  writeFileSync(join(root, "referee.rb"), `${referee}\nclass Linesman\nend\n`);
  vi.resetModules();
  await (await import("./analyzer.js")).analyze(options);

  const read = (file: string) => JSON.parse(readFileSync(join(outputDir, file), "utf8"));
  expect(read("Garage.h.json").language).toBe("objc");
  expect(read("project-summary.json").symbolLinks.map((l: { callName: string }) => l.callName)).toContain("format");
}, 60_000);
