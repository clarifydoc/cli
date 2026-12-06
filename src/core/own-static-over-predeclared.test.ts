/**
 * E-652: a name the language predeclares (libc's `write`, `open`) is the file's own where the file declares a static function
 * of that name; a file that declares none still calls libc's, whatever another file exports under the name.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "./scan-testkit.js";

describe("a file's own static function beats the predeclared name", () => {
  it("links the own static write, never the libc call of a file that has none", async () => {
    const scan = await scanFiles({
      "CMakeLists.txt": "project(league)\n",
      "whistle.c": "static int write(int fd, const char* text) { return fd; }\nint blow(int fd) { return write(fd, \"foul\"); }\n",
      "radio.c": "int broadcast(int fd) { return write(fd, \"goal\"); }\n",
      "lib.c": "int write(int fd, const char* text) { return 0; }\n",
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.callName === "write").map((l) => `${l.sourceFile}:${l.sourceSymbol} -> ${l.targetFile}`);
      expect(links).toEqual(["whistle.c:blow -> whistle.c"]);
    } finally {
      await scan.done();
    }
  });

  it("holds for any language that predeclares the name: an unexported Go function of the builtin's name", async () => {
    const scan = await scanFiles({
      "go.mod": "module example.com/league\n\ngo 1.21\n",
      "kit.go": "package league\n\nfunc delete(id int) int { return id }\n\nfunc Remove(id int) int { return delete(id) }\n",
      "bag.go": "package league\n\nfunc Prune(m map[string]int) { delete(m, \"x\") }\n",
    });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.callName === "delete").map((l) => `${l.sourceFile}:${l.sourceSymbol} -> ${l.targetFile}`);
      expect(links).toEqual(["kit.go:Remove -> kit.go"]);
    } finally {
      await scan.done();
    }
  });
});
