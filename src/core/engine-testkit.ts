import { afterEach, beforeEach, vi } from "vitest";
import { takeEngineDifferences } from "./engine-switch.js";
import { hasNativeModule } from "./native-module.js";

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
