import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The line of action.yml that names the cached build of a checkout. */
const line = /^ *(key="\$\(cd "\$GITHUB_ACTION_PATH" .*)$/m.exec(readFileSync(fileURLToPath(new URL("../action.yml", import.meta.url)), "utf8"))![1];

// The action's step runs in bash with GNU's sha256sum, which a Windows machine may not have.
describe.skipIf(process.platform === "win32")("the action's cache key", () => {
  let checkout: string;
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(checkout, file)), { recursive: true });
    writeFileSync(join(checkout, file), text);
  };
  const key = () => execFileSync("bash", ["-euo", "pipefail", "-c", `${line}\nprintf %s "$key"`], { encoding: "utf8", env: { ...process.env, GITHUB_ACTION_PATH: checkout } });

  beforeAll(() => {
    checkout = mkdtempSync(join(tmpdir(), "action-key-"));
    for (const file of ["package.json", "package-lock.json", "tsconfig.json", "tsdown.config.ts", "src/cli.ts", "scripts/copy-grammars.mjs", "native/match-reader.wasm", "native/match-reader/src/lib.rs"]) put(file, file);
  });
  afterAll(() => rmSync(checkout, { recursive: true, force: true }));

  it.each(["src/cli.ts", "scripts/copy-grammars.mjs", "tsdown.config.ts", "native/match-reader.wasm", "native/match-reader/src/lib.rs"])("changes with %s", (file) => {
    const before = key();
    expect(before).toMatch(/^[0-9a-f]{20}$/);
    put(file, "changed");
    expect(key()).not.toBe(before);
  });

  it("leaves out Rust's build output", () => {
    const before = key();
    put("native/target/release/match_reader.d", "x");
    expect(key()).toBe(before);
  });
});
