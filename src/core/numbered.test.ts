import { describe, expect, it } from "vitest";
import { addGraph, Numbered } from "./numbered.js";

describe("Numbered", () => {
  it("gives a text the number of its place, and the same one again", () => {
    const paths = new Numbered(["club.ts", "car.ts"]);
    expect(["car.ts", "pit.ts", "club.ts", "constructor", "pit.ts"].map((path) => paths.of(path))).toEqual([1, 2, 0, 3, 2]);
    expect(paths.texts).toEqual(["club.ts", "car.ts", "pit.ts", "constructor"]);
  });

  it("refuses a file that is there twice: the numbers behind it would be those of others", () => {
    expect(() => new Numbered(["club.ts", "car.ts", "club.ts"])).toThrow("a file is there twice");
  });

  it("lists what came behind the files when it is read, not when it is asked for", () => {
    const paths = new Numbered(["club.ts"]);
    const others = paths.behind(1);
    paths.of("pit.ts");
    expect([...others]).toEqual(["pit.ts"]);
  });
});

it("a graph is a row for each file, also for one without any other", () => {
  const paths = new Numbered(["club.ts", "car.ts"]);
  const numbers: number[] = [];
  addGraph((number) => numbers.push(number), paths, { "car.ts": ["pit.ts", "club.ts"], "club.ts": [] });
  expect(numbers).toEqual([1, 2, 2, 0, 0, 0]);
});
