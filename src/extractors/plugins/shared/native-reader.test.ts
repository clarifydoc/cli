import { describe, expect, it } from "vitest";
import { nativeReader } from "./native-reader.js";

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
