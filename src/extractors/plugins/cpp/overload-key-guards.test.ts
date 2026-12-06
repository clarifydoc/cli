/**
 * Guards on the C++ overload-key rules: a concept-constrained type parameter is no value parameter, a value expression written
 * as a template argument is no type, a tag-dispatch parameter the call passes is no constraint gadget, and an array parameter
 * takes a pointer.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { cppTemplateArgumentKind } from "./arg-kinds.js";

const SOURCE = `template <std::integral T> int score(T v, int e = 0) { return 1; }
template <class U, class V> int score(U v, V e = 0) { return 2; }
template <bool B> int mode(int a) { return 1; }
template <class T> int mode(long a) { return 2; }
template <size_t N> int width(int a) { return 1; }
template <class T> int width(long a) { return 2; }
int only(int v) { return 1; }
int only(int v, std::integral_constant<bool, kFast_v>) { return 2; }
int total(int row[], int n) { return 1; }
int total(double d, int n) { return 2; }
int avg(const int row[4], int n) { return 1; }
int avg(double d, int n) { return 2; }
void viaConcept(int a) { score<int>(a); }
void valueTrait(int a) { mode<std::is_integral<int>::value>(a); }
void valueSize(int a) { width<sizeof(int) * 2>(a); }
void tag(int a) { only(a, std::true_type{}); }
void arrays(int* p, int n) { total(p, n); avg(p, n); }
void localArray(int n) { int local[5]; total(local, n); }
`;

const linksOf = async () => {
  const scan = await scanFiles({ "CMakeLists.txt": "project(league)\n", "garage.cc": SOURCE });
  try {
    const lines = SOURCE.split("\n");
    return (scan.summary.symbolLinks ?? []).map((l) => ({ caller: l.sourceSymbol, target: l.targetLine, confidence: l.confidence, text: lines[l.targetLine - 1]!.trim() }));
  } finally {
    await scan.done();
  }
};

describe("C++ overload-key guards", () => {
  it("never drops an overload on a kind the reader cannot tell", async () => {
    const links = await linksOf();
    const of = (caller: string) => links.filter((l) => l.caller === caller);
    // A concept-constrained head is a type parameter as far as the reader knows: no EXTRACTED pick of the other overload.
    expect(of("viaConcept").filter((l) => l.confidence === "EXTRACTED" && l.target === 2)).toEqual([]);
    expect(of("valueTrait").filter((l) => l.confidence === "EXTRACTED" && l.target === 4)).toEqual([]);
    expect(of("valueSize").filter((l) => l.confidence === "EXTRACTED" && l.target === 6)).toEqual([]);
  });

  it("keeps a tag parameter the call passes", async () => {
    const links = await linksOf();
    expect(links.filter((l) => l.caller === "tag").map((l) => l.target)).toEqual([8]);
  });

  it("keys an array parameter as a pointer", async () => {
    const links = await linksOf();
    const arrays = links.filter((l) => l.caller === "arrays");
    expect(arrays.map((l) => [l.target, l.confidence])).toEqual([[9, "EXTRACTED"], [11, "EXTRACTED"]]);
    // A local array is untyped (a built-in element): it stays a tie, never a pick of the other overload.
    expect(links.filter((l) => l.caller === "localArray").every((l) => l.confidence !== "EXTRACTED" || l.target === 9)).toBe(true);
  });

  it("reads a template argument as a type only where it is one", () => {
    for (const t of ["int", "unsigned long", "Car*", "const Car&", "Club<Player>", "std::vector<int>"]) expect(cppTemplateArgumentKind(t), t).toBe("type");
    for (const t of ["3", "&kick", "sizeof(Car)", "std::is_integral<int>::value"]) expect(cppTemplateArgumentKind(t), t).toBe("value");
    for (const t of ["sizeof(int) * 2", "N & 1", "A < B", "std::is_integral_v<int>", "kGears", "Garage::kSlots", "N * 2"]) expect(cppTemplateArgumentKind(t), t).toBeNull();
  });
});
