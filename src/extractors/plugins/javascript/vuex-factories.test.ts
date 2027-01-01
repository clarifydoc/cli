import { describe, expect, it } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { parseSource } from "../../../parsers/parser-manager.js";
import { extractStoreShapes } from "./vuex-factories.js";

const shapesOf = async (src: string) => extractStoreShapes(await parseSource(src, "typescript" as never, "club.ts"), src, "club.ts");

/** A factory that takes so many names out of one call with as many arguments. */
const factory = (count: number): string => {
  const names = (of: string): string => Array.from({ length: count }, (_, i) => `${of}${i}`).join(", ");
  return `export const makeStore = (x) => { const { ${names("a")} } = useClub(${names("b")}); return { namespaced: true, actions: a1 }; };`;
};

describe("names taken out of one expression", () => {
  it("have a copy of it each", async () => {
    const locals = (await shapesOf(factory(2)))!.functions!["makeStore"]!.locals!;
    const call = { call: { ref: "useClub" }, args: [{ ref: "b0" }, { ref: "b1" }] };
    expect(locals).toEqual({ a0: { member: call, key: "a0" }, a1: { member: call, key: "a1" } });
    expect((locals["a0"] as { member: unknown }).member).not.toBe((locals["a1"] as { member: unknown }).member);
  });

  it("are left out with the file's shapes where the copies would be too many to write", async () => {
    expect(await shapesOf(factory(8_000))).toBeUndefined();
  });
});
