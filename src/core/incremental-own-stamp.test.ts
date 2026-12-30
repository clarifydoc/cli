import { afterAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { analyze } from "./analyzer.js";

/**
 * What a plugin reads beside a file (`preprocessStamp`) is that file's own: a bats test is read with the `PATH` its
 * helper sets, and the helper, or a plain script of the same folder, is not. One stamp for the whole folder, taken
 * from whichever file came first, kept the test's old links after the helper changed.
 */
describe("incremental runs after a change beside a file", () => {
  const dirs: string[] = [];
  afterAll(() => dirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
  const temp = (name: string) => {
    const dir = mkdtempSync(join(tmpdir(), `clarifydoc-own-stamp-${name}-`));
    dirs.push(dir);
    return dir;
  };

  const PATH_LINE = 'PATH="${BATS_TEST_DIRNAME}/../libexec:$PATH"\n';
  const HELPER = 'greet_club() {\n  echo "club"\n}\n';
  const project = (helper: string) => {
    const root = temp("src");
    const out = temp("out");
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    write("libexec/club-park", "#!/usr/bin/env bash\necho parked\n");
    // Read before the tests: files are taken in the order of their names.
    write("test/a-kit.bash", helper);
    write("test/plain.bats", '@test "adds" {\n  [ 1 -eq 1 ]\n}\n');
    write("test/x.bats", 'load a-kit\n\n@test "parks the club" {\n  run club-park\n  [ "$status" -eq 0 ]\n}\n');
    const run = (outputDir: string, incremental: boolean) =>
      analyze({ projectRoot: root, outputDir, lsp: false, gitHistory: false, incremental, stableOutput: true });
    const read = (outputDir: string, path: string) => readFileSync(join(outputDir, `${path}.json`), "utf-8");
    const imports = (outputDir: string) =>
      (JSON.parse(read(outputDir, "test/x.bats")) as { imports: Array<{ source: string }> }).imports.map((i) => i.source);
    return { out, write, run, read, imports };
  };

  it("drops the link a helper no longer makes, as a full run does", async () => {
    const p = project(PATH_LINE + HELPER);
    await p.run(p.out, true);
    expect(p.imports(p.out)).toContain("libexec/club-park");

    p.write("test/a-kit.bash", HELPER);
    await p.run(p.out, true);
    const full = temp("full");
    await p.run(full, false);
    expect(p.imports(full)).not.toContain("libexec/club-park");
    expect(p.imports(p.out)).toEqual(p.imports(full));
  });

  it("finds the link a helper starts to make, and a script added to its folder", async () => {
    const p = project(HELPER);
    await p.run(p.out, true);
    expect(p.imports(p.out)).not.toContain("libexec/club-park");

    p.write("test/a-kit.bash", PATH_LINE + HELPER);
    await p.run(p.out, true);
    expect(p.imports(p.out)).toContain("libexec/club-park");

    p.write("test/x.bats", 'load a-kit\n\n@test "parks the club" {\n  run club-park\n  run club-wash\n}\n');
    await p.run(p.out, true);
    expect(p.imports(p.out)).not.toContain("libexec/club-wash");
    p.write("libexec/club-wash", "#!/usr/bin/env bash\necho washed\n");
    await p.run(p.out, true);
    expect(p.imports(p.out)).toContain("libexec/club-wash");
  });

  it("reads no test again that the change does not reach", async () => {
    const p = project(PATH_LINE + HELPER);
    await p.run(p.out, true);
    const before = p.read(p.out, "test/plain.bats");
    const resolverOf = () => (JSON.parse(readFileSync(join(p.out, "manifest.json"), "utf-8")) as { entries: Record<string, { resolver?: string }> }).entries;
    const first = resolverOf();
    expect(first["test/x.bats"]!.resolver).not.toBe(first["test/plain.bats"]!.resolver);

    p.write("test/a-kit.bash", HELPER);
    await p.run(p.out, true);
    expect(resolverOf()["test/plain.bats"]!.resolver).toBe(first["test/plain.bats"]!.resolver);
    expect(p.read(p.out, "test/plain.bats")).toBe(before);
  });
});
