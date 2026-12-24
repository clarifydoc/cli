import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nativeReader } from "./native-reader.js";

const root = fileURLToPath(new URL("../../../../", import.meta.url));

interface NativeReaders {
  NATIVE_READERS: { name: string }[];
  sourcesHash(root: string): string;
  stampOf(module: WebAssembly.Module): string | null;
}

describe("nativeReader", () => {
  it("refuses a module of another version, on every read", () => {
    const read = nativeReader("go-reader", 0);
    expect(() => read("package league\n")).toThrow(/go-reader module is version \d+, expected 0/);
    expect(() => read("package league\n")).toThrow(/expected 0/);
  });

  it("throws for a module that is not there", () => {
    expect(() => nativeReader("no-reader", 1)("package league\n")).toThrow();
  });
});

describe("the committed modules", () => {
  it("are built from the sources in native/ (else run node scripts/build-native.mjs)", async () => {
    const { NATIVE_READERS, sourcesHash, stampOf } = (await import(/* @vite-ignore */ `${root}scripts/native-readers.mjs`)) as NativeReaders;
    const sources = sourcesHash(root);
    for (const { name } of NATIVE_READERS) {
      expect(stampOf(new WebAssembly.Module(readFileSync(`${root}native/${name}.wasm`))), name).toBe(sources);
    }
  });
});
