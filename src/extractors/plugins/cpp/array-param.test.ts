import { beforeAll, describe, expect, it } from "vitest";
import { readCpp } from "./antlr.js";
import { cppSpec } from "./index.js";
import { cppOverloadTypeKey } from "./arg-kinds.js";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import { scanFiles } from "../../../core/scan-testkit.js";

beforeAll(async () => { await ensureLanguagesLoaded(["cpp"]); });

const SRC = `struct Car { int id; };
template <size_t N> void tag(const char (&name)[N]) {}
void tag(int number) {}
void tag(const Car& car) {}
void park(Car (&cars)[4]) {}
void park(const Car& car) {}
void kick(Car c) {
  tag("striker");
  tag(7);
  tag(c);
  park(c);
}
`;

const PLAIN = SRC.replace("template <size_t N> ", "");

describe("C++ array-reference parameters", () => {
  it("reads an array reference as its element array", () => {
    const a = extractWithRegex(PLAIN, "club.cc", "cpp", undefined, readCpp(PLAIN));
    const params = (name: string) => a.functions.filter((f) => f.name === name).map((f) => f.params.map((p) => [p.name, p.type, p.typeAsWritten]));
    expect(params("tag")[0]).toEqual([["name", "const char[]", "const char[]"]]);
    expect(params("park")[0]).toEqual([["cars", "Car[]", "Car[]"]]);
  });

  it("reads the parameter text the same way where only the patterns read the signature", () => {
    expect(cppSpec.parseParam!("const char (&name)[N]")).toMatchObject({ name: "name", type: "const char[]", typeAsWritten: "const char[]" });
    expect(cppSpec.parseParam!("Car (*cars)[4]")).toMatchObject({ name: "cars", type: "Car[]" });
    expect(cppSpec.parseParam!("int (&)[3]")).toMatchObject({ name: "_", type: "int[]" });
    // A function pointer and a plain array stay what they were.
    expect(cppSpec.parseParam!("Car cars[4]")).toMatchObject({ name: "cars", type: "Car" });
  });

  it("reads a signature with a nested parenthesis where only the patterns read it (function pointer, array reference)", () => {
    const src = "struct Car { int id; };\nvoid apply(void (*fn)(int), int n) { }\nvoid paint(const char (&name)[8], int n) { }\ntemplate <> void paint<Car>(Car (&cars)[2], int n) { }\nvoid run() { }\n";
    const names = extractWithRegex(src, "club.cc", "cpp").functions.map((f) => `${f.name}@${f.line}`);
    expect(names).toEqual(["apply@2", "paint@3", "paint@4", "run@5"]);
    expect(extractWithRegex(src, "club.cc", "cpp").functions[1]!.params.map((p) => p.type)).toEqual(["const char[]", "int"]);
  });

  it("picks the array overload for a string literal and never for a Car", () => {
    for (const src of [SRC, PLAIN]) {
      const links = buildSymbolLinks([extractWithRegex(src, "club.cc", "cpp", undefined, readCpp(src))]);
      const target = (line: number) => links.filter((l) => l.sourceLine === line).map((l) => l.targetLine);
      expect(target(8)).toEqual([2]);
      expect(target(9)).toEqual([3]);
      expect(target(10)).toEqual([4]);
      expect(target(11)).toEqual([6]);
    }
  });

  it("keeps an array of a template parameter typed, so a class argument never fits it (real-repo shape)", async () => {
    const src = `struct Car { int id; };
template <class T> struct Drive {};
template <class T>
struct Drive<T*>
{
   template <auto Opts, class Value, class Ctx>
   static void op(Value&& value, Ctx&& ctx) {}
};
template <class T>
  requires(std::is_array_v<T>)
struct Drive<T>
{
   template <auto Opts, class V, size_t N>
   static void op(V (&value)[N], auto&& ctx) {}
};
void go(Ctx& ctx) {
   Car car{};
   Drive<Car>::template op<1>(car, ctx);
}
`;
    const scan = await scanFiles({ "drive.hpp": src });
    try {
      const links = scan.summary.symbolLinks!.filter((l) => l.callName.endsWith("op"));
      expect(links.map((l) => [l.targetLine, l.confidence])).toEqual([[7, "EXTRACTED"]]);
    } finally {
      await scan.done();
    }
  });

  it("folds an array to its element key", () => {
    expect(["const char[]", "int[]", "Car[]", "const char*[]"].map(cppOverloadTypeKey)).toEqual(["string", "int[]", "Car[]", "string[]"]);
  });
});
