import { describe, expect, it } from "vitest";
import { aliasedThrough, bindingRank, bindsBetter, type BoundValue } from "./value-binding.js";

describe("bindingRank", () => {
  it("ranks what a value may be bound to, 0 where it cannot", () => {
    const ranks = (value: string | null) => (["named", "readonly", "temporary", "temporary-readonly", "changeable", "unqualified", "any", null] as const).map((b) => bindingRank(value, b));
    expect(ranks("m")).toEqual([2, 1, 0, 0, 2, 2, null, null]);
    expect(ranks("c")).toEqual([0, 1, 0, 0, 0, null, null, null]);
    expect(ranks("r")).toEqual([0, 1, 3, 2, 3, 3, null, null]);
    expect(ranks("l")).toEqual([null, null, 0, 0, null, null, null, null]);
    expect(ranks(null)).toEqual(Array(8).fill(null));
  });
});

describe("bindsBetter", () => {
  const at = (value: string | null, binding: BoundValue["binding"]): BoundValue => ({ value, binding });

  it("needs one better place and no worse one", () => {
    expect(bindsBetter([at("m", "named")], [at("m", "readonly")])).toBe(true);
    expect(bindsBetter([at("m", "readonly")], [at("m", "named")])).toBe(false);
    expect(bindsBetter([at("m", "named"), at("m", "readonly")], [at("m", "readonly"), at("m", "named")])).toBe(false);
    expect(bindsBetter([at("m", "named")], [at("m", "named")])).toBe(false);
  });

  it("compares nothing where a value that would decide is not known", () => {
    expect(bindsBetter([at("r", "temporary"), at(null, "named")], [at("r", "readonly"), at(null, "readonly")])).toBe(false);
    expect(bindsBetter([at("r", "temporary"), at(null, "readonly")], [at("r", "readonly"), at(null, "readonly")])).toBe(true);
    expect(bindsBetter([at("m", "changeable")], [at("m", null)])).toBe(false);
  });

  it("compares a member that takes no object by its arguments alone", () => {
    expect(bindsBetter([at("c", "any"), at("m", "named")], [at("c", "readonly"), at("m", "readonly")])).toBe(true);
    expect(bindsBetter([at("m", "changeable")], [at("m", "any")])).toBe(false);
  });
});

describe("aliasedThrough", () => {
  const held = (kind: "value" | "reference" | "pointer", readonly = false) => ({ held: kind, readonly });

  it("holds what the aliases say together, the outermost first", () => {
    expect(aliasedThrough([held("value"), held("value", true)])).toEqual(held("value", true));
    expect(aliasedThrough([held("reference"), held("value", true)])).toEqual(held("reference", true));
    expect(aliasedThrough([held("pointer", true), held("value")])).toEqual(held("pointer", true));
    // `const` on a pointer or a reference is not its target's.
    expect(aliasedThrough([held("value", true), held("pointer")])).toEqual(held("pointer"));
    expect(aliasedThrough([held("reference", true), held("reference")])).toEqual(held("reference"));
  });

  it("does not say where one of them does not, or a pointer is of a pointer", () => {
    expect(aliasedThrough([held("value"), null])).toBeNull();
    expect(aliasedThrough([held("pointer"), held("pointer")])).toBeNull();
  });
});
