/**
 * E-636: a project function named like library noise (`make`, `format`, `push`) is reached by a bare call of it; a call
 * written through a namespace or template-id qualifier (`fmt::format(…)`, `Box<T>::format(…)`) and the C library's own
 * names (`write`) are never it.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const sources = {
  "garage.h": `#pragma once
struct Car { int id; };
Car make(int id);
int format(const Car& car);
int push(int car);
int write(int fd);
int select(int fd);
`,
  "garage.cc": `#include "garage.h"
Car make(int id) { return Car{id}; }
int format(const Car& car) { return car.id; }
int push(int car) { return car; }
int write(int fd) { return fd; }
int select(int fd) { return fd; }
`,
  "main.cc": `#include "garage.h"
int bare(int id) { auto car = make(id); return format(car) + push(id); }
int libc(int fd) { return write(fd); }
int global(int fd) { return ::select(fd) + ::write(fd); }
int qualified(const Car& car) { return fmt::format(car) + Box<Car>::format(car); }
int both(const Car& car) { return fmt::format(car) + format(car); }
int boxed(const Car& car) { return Box<Car>::format(car) + format(car); }
int nested(const Car& car) { return detail::format(car) + format(car); }
`,
};

describe("C++ bare calls named like library noise", () => {
  it("links a bare call to the project's own function, and nothing through a qualifier or libc", async () => {
    const scan = await scanFiles(sources);
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "main.cc");
      const from = (fn: string): string[] => links.filter((l) => l.sourceSymbol === fn).map((l) => `${l.callName}>${l.targetSymbol}`).sort();
      expect(from("bare")).toEqual(["format>format", "make>make", "push>push"]);
      expect(from("libc")).toEqual([]);
      expect(from("qualified")).toEqual([]);
      expect(from("global")).toEqual([]);
      // The qualified call first does not hide the bare one after it.
      expect(from("both")).toEqual(["format>format"]);
      expect(from("boxed")).toEqual(["format>format"]);
      expect(from("nested")).toEqual(["format>format"]);
    } finally { await scan.done(); }
  });
});
