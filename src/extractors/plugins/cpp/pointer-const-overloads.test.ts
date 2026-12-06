/**
 * E-651: `check(const Car*)` beside `check(Car*)` are told apart by the constness of the pointer variable passed, and a
 * parameter read with a trailing attribute macro (`const Car* car CLUB_LIFETIME_BOUND`) is named by its own name.
 * (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { readCpp } from "./antlr.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";

const SOURCE = `struct Car { int id; };
struct Garage {
  static Car* check(Car* car, bool deep = true) { return car; }
  static const Car* check(const Car* car, bool deep = true) { return car; }
};
void mutableCar(Car* car) { Garage::check(car); }
void constCar(const Car* car) { Garage::check(car); }
void locals() {
  Car* open = nullptr;
  const Car* parked = nullptr;
  Garage::check(open);
  Garage::check(parked);
}
void unknown() { Garage::check(Garage::check(nullptr)); }
void tagged(const Car* car CLUB_LIFETIME_BOUND, Car* spare CLUB_GUARDED_BY(mu)) {
  Garage::check(car);
  Garage::check(spare);
}
`;

describe("C++ overloads told apart by a const pointee (E-651)", () => {
  it("picks the overload of the same constness; an unknown argument stays a tie", async () => {
    const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.cc": SOURCE });
    try {
      const lines = SOURCE.split("\n");
      const by = (caller: string) =>
        (scan.summary.symbolLinks ?? [])
          .filter((x) => x.sourceSymbol === caller && x.callName.endsWith("check"))
          .map((x) => (x.confidence === "AMBIGUOUS" ? "ambiguous: " : "") + lines[x.targetLine - 1]!.trim().replace(/\(.*$/, ""));
      expect(by("mutableCar")).toEqual(["static Car* check"]);
      expect(by("constCar")).toEqual(["static const Car* check"]);
      expect(by("locals").sort()).toEqual(["static Car* check", "static const Car* check"]);
      expect(by("unknown").every((l) => l.startsWith("ambiguous: "))).toBe(true);
      expect(by("tagged").sort()).toEqual(["static Car* check", "static const Car* check"]);
    } finally {
      await scan.done();
    }
  });

  it("reads the name of a parameter before its attribute macro, and leaves a type word alone", async () => {
    await ensureLanguagesLoaded(["cpp"]);
    const src = `void tagged(const Car* car CLUB_LIFETIME_BOUND, Car* spare CLUB_GUARDED_BY(mu), unsigned long SIZE_T, Kickoff KICKOFF_TIME) {
  park(car);
}
`;
    const parsed = extractWithRegex(src, "src/a.cc", "cpp", undefined, readCpp(src));
    expect(parsed.functions[0]!.params.map((p) => `${p.name}:${p.type}`)).toEqual(["car:const Car", "spare:Car", "SIZE_T:unsigned long", "KICKOFF_TIME:Kickoff"]);
  });
});
