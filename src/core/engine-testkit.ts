import { resolve } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { takeEngineDifferences } from "./engine-switch.js";
import { hasNativeModule, nativeModule } from "./native-module.js";

/** Vitest helpers for the units that exist in TypeScript and in Rust. Not imported by the product. */

/** After each test around the call: the variables it set and the differences it made are gone. */
export function resetEngines(): void {
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });
}

/** Skips the tests around the call where the module of the linker is not built, and says how to build it. */
export function needsLinker(): void {
  beforeEach((context) => context.skip(!hasNativeModule("linker"), "native/linker.wasm is not built: node scripts/build-engine.mjs"));
}

/** Expects that the module was built from the sources that stand here. */
export async function expectOfItsSources(name: string): Promise<void> {
  // Plain JavaScript that a script runs; a variable path keeps tsc out of it.
  const path = "../../scripts/native-readers.mjs";
  const { sourcesHash, stampOf } = (await import(/* @vite-ignore */ path)) as { sourcesHash(root: string, name: string): string; stampOf(module: WebAssembly.Module): string | null };
  expect(stampOf(nativeModule(name))).toBe(sourcesHash(resolve(import.meta.dirname, "../.."), name));
}
