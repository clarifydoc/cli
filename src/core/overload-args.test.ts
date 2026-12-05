import { describe, it, expect } from "vitest";
import { argFit, bestOverload, possibleOverloads, type TypeHierarchy } from "./overload-args.js";

/** Car ← Van, Lorry implements an external `Serializable`. */
const types: TypeHierarchy = {
  ancestors(t) {
    if (t === "Car") return { names: new Set(), closed: true };
    if (t === "Van") return { names: new Set(["Car"]), closed: true };
    if (t === "Lorry") return { names: new Set(["Serializable"]), closed: false };
    return null;
  },
};

describe("argFit", () => {
  it("ranks exact over assignable over unknown, and rules out the impossible", () => {
    expect(argFit("string", "string", types)).toBe(3);
    expect(argFit("int", "long", types)).toBe(2);
    expect(argFit("Van", "Car", types)).toBe(2);
    expect(argFit("string", "object", types)).toBe(1);
    expect(argFit("string", "CharSequence", types)).toBe(1); // an external type may be a supertype
    expect(argFit("@x", "Car", types)).toBe(1);
    expect(argFit("string", "int", types)).toBe(0);
    expect(argFit("long", "int", types)).toBe(0); // narrowing
    expect(argFit("string", "Car", types)).toBe(0);
    expect(argFit("Car", "Van", types)).toBe(0); // a supertype is no subtype, and Car's supertypes are all known
    expect(argFit("Lorry", "Comparable", types)).toBe(1); // Lorry's supertypes are not all known
    expect(argFit("ByteArray", "Car", types)).toBe(0); // an external type never extends a project class
    expect(argFit("null", "int", types)).toBe(0);
    expect(argFit("null", "Car", types)).toBe(1);
  });

  it("matches a lambda's arity and result against a functional parameter", () => {
    expect(argFit("->0:void", "->0:void", types)).toBe(3);
    expect(argFit("->0:void", "->0:value", types)).toBe(0);
    expect(argFit("->0", "->0:value", types)).toBe(2); // an expression body could be either
    expect(argFit("->1:void", "->0:void", types)).toBe(0);
    expect(argFit("->", "->1:value", types)).toBe(2); // arity open
    expect(argFit("->0:void", "string", types)).toBe(0);
    expect(argFit("->0:void", "Car", types)).toBe(1); // a project interface might be functional
  });
});

describe("bestOverload", () => {
  it("picks the overload the arguments fit best, -1 on a tie or when nothing is known", () => {
    const score = [{ types: ["string", "int"], variadic: false }, { types: ["object", "string"], variadic: false }];
    expect(bestOverload(["string", "int"], score, types)).toBe(0);
    expect(bestOverload(["string", "string"], score, types)).toBe(1);
    expect(bestOverload(["@a", "?"], score, types)).toBe(-1);
    const run = [{ types: ["->0:void"], variadic: false }, { types: ["->0:value"], variadic: false }];
    expect(bestOverload(["->0"], run, types)).toBe(-1);
    expect(bestOverload(["->0:void"], run, types)).toBe(0);
  });

  it("does not compare arguments past a variadic parameter", () => {
    const log = [{ types: ["string", "object"], variadic: true }, { types: ["int", "string"], variadic: false }];
    expect(bestOverload(["string", "int"], log, types)).toBe(0);
  });
});

describe("ranked conversions (C++)", () => {
  it("ranks exact over promotion over conversion, and leaves unranked scores alone", () => {
    expect(argFit("int", "int", types, true)).toBe(4);
    expect(argFit("float", "double", types, true)).toBe(3);
    expect(argFit("int", "double", types, true)).toBe(2);
    expect(argFit("int", "double", types)).toBe(2);
    expect(argFit("@x", "int", types, true)).toBe(1);
    expect(bestOverload(["float"], [{ types: ["int"], variadic: false }, { types: ["double"], variadic: false }], types, true)).toBe(1);
    expect(bestOverload(["int"], [{ types: ["double"], variadic: false }, { types: ["float"], variadic: false }], types, true)).toBe(-1);
    expect(bestOverload(["int"], [{ types: ["long"], variadic: false }, { types: ["double"], variadic: false }], types)).toBe(-1);
    // `int` to `long` is a conversion, like `int` to `double`: the compiler calls `f(5)` ambiguous.
    expect(argFit("int", "long", types, true)).toBe(2);
    expect(bestOverload(["int"], [{ types: ["long"], variadic: false }, { types: ["double"], variadic: false }], types, true)).toBe(-1);
  });
});

describe("a conversion the plugin states (convertsTo)", () => {
  // The C++ manifest states `basic_string` → `string_view`; core knows no string class by name.
  const viaView = { convertsTo: { basic_string: ["string_view"] } } as const;
  it("takes a string argument by its own class first, then by the view it converts to", () => {
    expect(argFit("basic_string", "basic_string", types, viaView)).toBe(4);
    expect(argFit("basic_string", "string_view", types, viaView)).toBe(3);
    expect(argFit("string_view", "basic_string", types, viaView)).toBe(1);
    expect(bestOverload(["basic_string"], [{ types: ["string_view"], variadic: false }, { types: ["basic_string"], variadic: false }], types, viaView)).toBe(1);
    expect(bestOverload(["basic_string"], [{ types: ["string_view"], variadic: false }, { types: ["Club"], variadic: false }], types, viaView)).toBe(0);
  });
  it("ranks no conversion the plugin does not state", () => {
    expect(argFit("basic_string", "string_view", types, true)).toBe(1);
  });
});

describe("possibleOverloads", () => {
  const one = (...t: (string | null)[]) => ({ types: t, variadic: false });
  it("keeps every overload no argument misfits where the arguments cannot tell them apart", () => {
    // Two untyped parameters (a template's) tie; the one a `Car` argument misfits (`int`) is not the family.
    expect(bestOverload(["Car"], [one(null), one(null), one("int")], types)).toBe(-1);
    expect(possibleOverloads(["Car"], [one(null), one(null), one("int")], types)).toEqual([0, 1]);
  });
  it("is every overload where no argument's kind is known", () => {
    expect(possibleOverloads(["?"], [one("int"), one("Car")], types)).toEqual([0, 1]);
  });
});
