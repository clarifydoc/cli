import { readFileSync, readdirSync } from "fs";
import { join } from "path";
import { defineConfig } from "vitest/config";

const EXCLUDE = ["node_modules/**", "dist/**", "test-fixtures/**"];

/**
 * Test files that replace or reset a module. The rest of the suite shares its loaded modules, so a replacement would
 * reach the files that run after it: these get a process of their own.
 */
const REPLACES_MODULES = /^\s*vi\.(?:mock|doMock|resetModules|stubGlobal)\(/m;
const isolated = (readdirSync(join(import.meta.dirname, "src"), { recursive: true }) as string[])
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => `src/${file.replaceAll("\\", "/")}`)
  .filter((file) => REPLACES_MODULES.test(readFileSync(join(import.meta.dirname, file), "utf-8")));

// Scope vitest to ClarifyDoc's own source tests.
export default defineConfig({
  test: {
    // A temp folder of its own for each run, removed after it.
    globalSetup: ["src/test-temp-folder.ts"],
    // Plugins load lazily in production; tests get everything up front.
    setupFiles: ["src/test-setup.ts"],
    projects: [
      // Loading every plugin per test file cost more than the tests: a worker loads them once and keeps them. A test
      // that changes process state (an environment variable, a registry) therefore puts it back itself.
      { extends: true, test: { name: "shared", isolate: false, include: ["src/**/*.test.ts"], exclude: [...EXCLUDE, ...isolated] } },
      { extends: true, test: { name: "isolated", include: isolated, exclude: EXCLUDE } },
    ],
  },
});
