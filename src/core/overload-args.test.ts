import { describe, it, expect } from "vitest";
import { argFit, bestOverload, possibleOverloads, SPREAD_KIND, type TypeHierarchy } from "./overload-args.js";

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

describe("an array argument", () => {
  const plain = { ancestors: (t: string) => (t === "Club" ? { names: new Set<string>(), closed: true } : null) };
  const listed = { ...plain, valueSupertypes: (k: string) => (k === "[]" ? ["Cloneable"] : undefined) };

  it("fits no library class but the ones the language lists for an array", () => {
    expect(argFit("String[]", "Date", listed)).toBe(0);
    expect(argFit("String[]", "->0:value", listed)).toBe(0);
    expect(argFit("String[]", "Cloneable", listed)).toBe(1);
    expect(argFit("String[]", "Object[]", listed)).toBe(1);
    expect(argFit("String[]", "object", listed)).toBe(1);
    expect(argFit("String[]", "Club", listed)).toBe(0);
  });

  it("stays unknown where the language lists none", () => {
    expect(argFit("String[]", "Date", plain)).toBe(1);
  });
});

describe("a spread argument (SPREAD_KIND)", () => {
  const fixed = { types: ["List"], variadic: false };
  const repeated = { types: ["Car"], variadic: true, tail: "Car", tailArray: "Car[]" };
  it("fits only a variadic tail, at its position", () => {
    expect(argFit(SPREAD_KIND, "List", types)).toBe(0);
    expect(argFit(SPREAD_KIND, null, types)).toBe(0);
    expect(bestOverload([SPREAD_KIND], [fixed, repeated], types)).toBe(1);
    expect(bestOverload(["Van", SPREAD_KIND], [{ types: ["Car", "Car"], variadic: true, tail: "Car" }, { types: ["Van", "List"], variadic: false }], types)).toBe(0);
    // The first argument is past no repeated parameter here: a fixed one stands at its position.
    expect(possibleOverloads([SPREAD_KIND], [{ types: ["Car", "Car"], variadic: true, tail: "Car" }, fixed], types)).toEqual([]);
  });
  it("tells nothing apart between two variadic overloads", () => {
    expect(bestOverload([SPREAD_KIND], [repeated, { types: ["Seat"], variadic: true, tail: "Seat" }], types)).toBe(-1);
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

describe("primitives a plugin lets convert to one another (convertsAmong)", () => {
  const among = { convertsTo: {}, convertsAmong: ["boolean", "char", "int", "long", "double"] } as const;
  it("ranks a narrowing a conversion: below a widening to the same family, above an impossible fit", () => {
    expect(argFit("int", "char", types, among)).toBe(2);
    expect(argFit("double", "int", types, among)).toBe(2);
    expect(argFit("boolean", "int", types, among)).toBe(3);
    expect(argFit("int", "char", types, true)).toBe(0);
    expect(argFit("int", "Car", types, among)).toBe(0);
    expect(argFit("int", "string", types, among)).toBe(0);
  });
  it("counts a narrowing only where no overload fits without one", () => {
    const one = (t: string) => ({ types: [t], variadic: false });
    // `long` fits `int` by widening: the narrowing to `char` is left out, as it was before the plugin stated it.
    expect(bestOverload(["int"], [one("char"), one("long")], types, among)).toBe(1);
    expect(possibleOverloads(["int"], [one("char"), one("long")], types, among)).toEqual([1]);
    // Nothing else fits: the narrowing is the choice, and two of them tie.
    expect(bestOverload(["int"], [one("char"), one("Car")], types, among)).toBe(0);
    expect(bestOverload(["double"], [one("char"), one("int")], types, among)).toBe(-1);
    expect(possibleOverloads(["double"], [one("char"), one("int"), one("Car")], types, among)).toEqual([0, 1]);
  });
});

describe("a parameter written with template arguments", () => {
  it("takes a class derived from its head, as the supertype is listed by its simple name", () => {
    expect(argFit("Van", "Car<T>", types, true)).toBe(3);
    expect(argFit("Van", "Truck<T>", types, true)).toBe(0);
  });
});

describe("a dependent argument known by its spelling (~key)", () => {
  it("takes the parameter spelled the same exactly, and any other parameter as unknown", () => {
    expect(argFit("~whistle_t<T>", "whistle_t<T>", types, true)).toBe(4);
    expect(argFit("~whistle_t<T>", "Club", types, true)).toBe(1);
    expect(bestOverload(["~whistle_t<T>"], [{ types: ["Club"], variadic: false }, { types: ["whistle_t<T>"], variadic: false }], types, true)).toBe(1);
  });
});

describe("primitives a plugin lets convert to one another (convertsAmong)", () => {
  const among = { convertsTo: {}, convertsAmong: ["boolean", "char", "int", "long", "double"] } as const;
  it("ranks a narrowing a conversion: below a widening to the same family, above an impossible fit", () => {
    expect(argFit("int", "char", types, among)).toBe(2);
    expect(argFit("double", "int", types, among)).toBe(2);
    expect(argFit("boolean", "int", types, among)).toBe(3);
    expect(argFit("int", "char", types, true)).toBe(0);
    expect(argFit("int", "Car", types, among)).toBe(0);
    expect(argFit("int", "string", types, among)).toBe(0);
  });
  it("counts a narrowing only where no overload fits without one", () => {
    const one = (t: string) => ({ types: [t], variadic: false });
    // `long` fits `int` by widening: the narrowing to `char` is left out, as it was before the plugin stated it.
    expect(bestOverload(["int"], [one("char"), one("long")], types, among)).toBe(1);
    expect(possibleOverloads(["int"], [one("char"), one("long")], types, among)).toEqual([1]);
    // Nothing else fits: the narrowing is the choice, and two of them tie.
    expect(bestOverload(["int"], [one("char"), one("Car")], types, among)).toBe(0);
    expect(bestOverload(["double"], [one("char"), one("int")], types, among)).toBe(-1);
    expect(possibleOverloads(["double"], [one("char"), one("int"), one("Car")], types, among)).toEqual([0, 1]);
  });
});

describe("a dependent argument known by its spelling (~key)", () => {
  it("takes the parameter spelled the same exactly, and any other parameter as unknown", () => {
    expect(argFit("~whistle_t<T>", "whistle_t<T>", types, true)).toBe(4);
    expect(argFit("~whistle_t<T>", "Club", types, true)).toBe(1);
    expect(bestOverload(["~whistle_t<T>"], [{ types: ["Club"], variadic: false }, { types: ["whistle_t<T>"], variadic: false }], types, true)).toBe(1);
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
  it("leaves out, where conversions are ranked, an overload a tied one fits exactly where it fits less", () => {
    // `dribble(ball, 'x')`: two overloads naming `char` tie; the one whose template parameter would take the `char` is less specialized.
    expect(possibleOverloads(["?", "char"], [one(null, "char"), one("Pitch", "char"), one(null, null)], types, true)).toEqual([0, 1]);
    // Unranked, every overload no argument misfits stays.
    expect(possibleOverloads(["?", "char"], [one(null, "char"), one("Pitch", "char"), one(null, null)], types)).toEqual([0, 1, 2]);
    // A promotion proves nothing beside a template parameter, which deduces the `char` exactly.
    expect(possibleOverloads(["?", "char"], [one(null, "int"), one("Pitch", "int"), one(null, null)], types, true)).toEqual([0, 1, 2]);
  });
  it("never leaves out an overload whose parameter differs where the argument's kind is unknown", () => {
    // `kick('l', power)` with `power` of no known kind: `kick(char, int)` is exact on the `char`, yet a `long power` makes
    // `kick(F, long)` the better one, so neither `int` nor `short` outranks it there.
    expect(possibleOverloads(["char", "?"], [one("char", "int"), one("char", "short"), one(null, "long")], types, true)).toEqual([0, 1, 2]);
    // The same parameter where the argument is unknown: the template parameter that would take the `char` still loses.
    expect(possibleOverloads(["char", "?"], [one("char", "long"), one("char", "long"), one(null, "long")], types, true)).toEqual([0, 1]);
  });
  it("tells a tied family of thousands apart without comparing every overload with every other", () => {
    // One overload per kit, every call passing a kit of no known kind: all of them tie, none outranks another.
    const family = Array.from({ length: 5000 }, (_, i) => one("Club", "char", `Kit${i}`));
    const started = performance.now();
    expect(possibleOverloads(["Club", "char", "?"], family, types, true)).toHaveLength(5000);
    expect(performance.now() - started).toBeLessThan(2000);
  });
  it("tells a tied family of thousands of two scores apart without comparing every overload with every other", () => {
    // Half the overloads take a `char mark`, half an `int mark`: the `char` call scores them apart, yet each names its own
    // kit where the argument's kind is unknown, so none outranks another and every one stays.
    // One call per kit, as a source file calling each of them makes.
    const family = Array.from({ length: 3000 }, (_, i) => one("Club", i % 2 ? "int" : "char", `Kit${i}`));
    const started = performance.now();
    for (let call = 0; call < 200; call++) expect(possibleOverloads(["Club", "char", "?"], family, types, true)).toHaveLength(3000);
    expect(performance.now() - started).toBeLessThan(2000);
    // Over the same kit, the exact `char` outranks the promoted `int`.
    expect(possibleOverloads(["Club", "char", "?"], [one("Club", "int", "Kit"), one("Club", "char", "Kit"), one("Club", "char", "Ball")], types, true)).toEqual([1, 2]);
  });
});

describe("an unsigned key beside its signed twin (signedTwin)", () => {
  const ranking = { convertsTo: {}, convertsAmong: ["boolean", "char", "uchar", "int", "uint", "long", "ulong"], signedTwin: { uchar: "char", uint: "int", ulong: "long" } } as const;
  it("has no twin for a type named like a member that every object inherits", () => {
    for (const name of ["toString", "constructor", "valueOf", "__proto__"]) {
      const none: TypeHierarchy = { ancestors: (t) => (t === name || t === "Car" ? { names: new Set(), closed: true } : null) };
      expect(argFit(name, "uint", none, ranking), name).toBe(0);
      expect(argFit("uint", name, none, ranking), name).toBe(0);
      expect(argFit(name, "Car", none, ranking), name).toBe(0);
    }
  });

  it("fits as the twin does, a conversion at best where the keys differ", () => {
    expect(argFit("uint", "uint", types, ranking)).toBe(4);
    expect(argFit("int", "uint", types, ranking)).toBe(2);
    expect(argFit("int", "ulong", types, ranking)).toBe(2);
    expect(argFit("uint", "long", types, ranking)).toBe(2);
    expect(argFit("uchar", "int", types, ranking)).toBe(3);
    // A narrowing stays a narrowing: counted only where nothing else fits.
    expect(argFit("ulong", "uint", types, ranking)).toBe(2);
    expect(argFit("uint", "Car", types, ranking)).toBe(0);
    expect(bestOverload(["int"], [{ types: ["uchar"], variadic: false }, { types: ["ulong"], variadic: false }], types, ranking)).toBe(1);
    expect(bestOverload(["ulong"], [{ types: ["uint"], variadic: false }, { types: ["int"], variadic: false }], types, ranking)).toBe(-1);
  });
});

describe("library classes whose supertypes the language states (libraryAncestors)", () => {
  /** A project `Penalty` extends the library `Foul`; `Foul` → `Infraction` → `Incident`; `Booking` is the project's own. */
  const LIBRARY: Readonly<Record<string, readonly string[]>> = { Foul: ["Infraction", "Incident"], Infraction: ["Incident"], Incident: [] };
  const known: TypeHierarchy = {
    ancestors(t) {
      if (t === "Penalty") return { names: new Set(["Foul"]), closed: false, libraryReached: true };
      if (t === "Booking") return { names: new Set(), closed: true };
      return null;
    },
    libraryAncestors: (t) => LIBRARY[t],
  };

  it("fits a library class, or a project class over one, to each stated supertype as assignable", () => {
    expect(argFit("Foul", "Incident", known)).toBe(2);
    expect(argFit("Penalty", "Incident", known)).toBe(2);
    expect(argFit("Penalty", "Infraction", known)).toBe(2);
    expect(argFit("Foul", "Foul", known)).toBe(3);
    // What the table does not state stays unknown, never impossible.
    expect(argFit("Foul", "Serializable", known)).toBe(1);
    expect(argFit("Whistle", "Incident", known)).toBe(1);
    expect(argFit("Foul", "object", known)).toBe(1);
    // A library class never reaches a project class, and a project class's closed hierarchy says it all.
    expect(argFit("Foul", "Booking", known)).toBe(0);
    expect(argFit("Booking", "Incident", known)).toBe(0);
  });

  it("rules a value out of a stated library class", () => {
    expect(argFit("string", "Incident", known)).toBe(0);
    expect(argFit("int", "Foul", known)).toBe(0);
    expect(argFit("0", "Foul", known)).toBe(0);
    expect(argFit("string", "Whistle", known)).toBe(1);
  });

  it("picks the overload whose parameter the library class reaches over the top type", () => {
    const candidates = [
      { types: ["string", "object"], variadic: false },
      { types: ["string", "Incident"], variadic: false },
    ];
    expect(bestOverload(["string", "Foul"], candidates, known)).toBe(1);
    expect(bestOverload(["string", "Penalty"], candidates, known)).toBe(1);
    expect(bestOverload(["string", "string"], candidates, known)).toBe(0);
    expect(bestOverload(["string", "Foul"], candidates, types)).toBe(-1);
  });

  /** `Caution` (project) extends the library `Infraction`; `Card` is a project interface `Caution` implements beside it. */
  const nearer: TypeHierarchy = {
    ancestors(t) {
      if (t === "Caution") return { names: new Set(["Infraction", "Card"]), closed: false, libraryReached: true };
      if (t === "Card") return { names: new Set(), closed: true };
      return null;
    },
    libraryAncestors: (t) => LIBRARY[t],
  };

  it("picks the overload on the nearer supertype where the stated chain orders the two", () => {
    const one = (...keys: string[]) => keys.map((k) => ({ types: [k], variadic: false }));
    // A project class over a library one: the supertype it names beats one reached only through the library's chain.
    expect(bestOverload(["Penalty"], one("Incident", "Foul"), known)).toBe(1);
    expect(bestOverload(["Caution"], one("Incident", "Infraction"), nearer)).toBe(1);
    // A library class: the nearer of two stated supertypes.
    expect(bestOverload(["Foul"], one("Incident", "Infraction"), known)).toBe(1);
    expect(bestOverload(["Foul"], one("Infraction", "Incident", "object"), known)).toBe(0);
  });

  it("keeps a tie where the chain does not order every parameter", () => {
    const one = (...keys: string[]) => keys.map((k) => ({ types: [k], variadic: false }));
    // A project interface and a library supertype: neither is the other's subtype.
    expect(bestOverload(["Caution"], one("Card", "Incident"), nearer)).toBe(-1);
    // Each overload nearer at one argument and farther at the other.
    const crossed = [{ types: ["Infraction", "Incident"], variadic: false }, { types: ["Incident", "Infraction"], variadic: false }];
    expect(bestOverload(["Foul", "Foul"], crossed, known)).toBe(-1);
    // The same parameters twice say nothing.
    expect(bestOverload(["Foul"], one("Incident", "Incident"), known)).toBe(-1);
    // Without the stated chain, the language's own project hierarchy is not ordered here.
    expect(bestOverload(["Van"], one("Car", "Car"), types)).toBe(-1);
  });

  it("keeps a tie where an argument is not known to fit the narrower parameter", () => {
    const one = (...keys: string[]) => keys.map((k) => ({ types: [k], variadic: false }));
    // A library class the table does not hold fits both as unknown: it may be neither, so the narrower is no choice.
    expect(bestOverload(["Whistle"], one("Incident", "Foul"), known)).toBe(-1);
    expect(bestOverload(["Whistle"], one("Infraction", "Incident"), known)).toBe(-1);
    // A project class over such a library class, and an argument of no known kind beside a known one.
    const over: TypeHierarchy = { ...known, ancestors: (t) => (t === "Steward" ? { names: new Set(["Whistle"]), closed: false, libraryReached: true } : known.ancestors(t)) };
    expect(bestOverload(["Steward"], one("Incident", "Foul"), over)).toBe(-1);
    const pair = [{ types: ["string", "Incident"], variadic: false }, { types: ["string", "Foul"], variadic: false }];
    expect(bestOverload(["string", "?"], pair, known)).toBe(-1);
    // Known to fit the narrower key at the one argument where the keys differ: the narrower is the call.
    expect(bestOverload(["Whistle", "Foul"], [{ types: ["Whistle", "Incident"], variadic: false }, { types: ["Whistle", "Foul"], variadic: false }], known)).toBe(1);
  });
});
