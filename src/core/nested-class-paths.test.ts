import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { ProjectAnalysis } from "../types/analysis.js";
import { scanFiles as scan } from "./scan-testkit.js";

const PKG = "src/main/java/com/example/league";

/** The link a call makes, by its written name: the target symbol and its line. */
const reached = (summary: ProjectAnalysis, callName: string): string[] =>
  summary.symbolLinks.filter((l) => l.callName === callName && l.relation !== "reference").map((l) => `${l.targetSymbol}@${l.targetLine}`);

describe("a call written through a nested class path finds the member of that class (real-repo FP shape)", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      // Three classes named `Builder`: one in `Car`, one in `Truck`, one beside them in `Garage`.
      [`${PKG}/Garage.java`]: `package com.example.league;
public class Garage {
    public static class Car {
        public static class Builder {
            public static void make() {}
        }
        public static void make() {}
        public static void park() {}
    }
    public static class Truck {
        public static class Builder {
            public static void make() {}
        }
    }
    public static class Builder {
        public static void make() {}
        public static void polish() {}
    }
}
`,
      [`${PKG}/Shop.java`]: `package com.example.league;
import com.example.league.Garage;
public class Shop {
    void run() {
        Garage.Car.Builder.make();
        Garage.Truck.Builder.make();
        Garage.Builder.make();
        Garage.Builder.polish();
        Garage.Car.park();
        Garage.Car.make();
    }
}
`,
    }));
  });
  afterAll(() => done());

  it("lands each written path on the Builder nested there, not the last or the outer one", () => {
    expect(reached(summary, "Garage.Car.Builder.make")).toEqual(["Garage.Car.Builder.make@5"]);
    expect(reached(summary, "Garage.Truck.Builder.make")).toEqual(["Garage.Truck.Builder.make@12"]);
    expect(reached(summary, "Garage.Builder.make")).toEqual(["Garage.Builder.make@16"]);
  });

  it("keeps the links that were right", () => {
    expect(reached(summary, "Garage.Builder.polish")).toEqual(["Garage.Builder.polish@17"]);
    expect(reached(summary, "Garage.Car.park")).toEqual(["Garage.Car.park@8"]);
    expect(reached(summary, "Garage.Car.make")).toEqual(["Garage.Car.make@7"]);
  });
});

describe("a call written through a namespace-nested class path (TypeScript)", () => {
  let summary: ProjectAnalysis;
  let done: () => Promise<void>;
  beforeAll(async () => {
    ({ summary, done } = await scan({
      "src/garage.ts": `export namespace Garage {
  export class Car {
    static make() {}
  }
  export namespace Inner {
    export class Car {
      static park() {}
      static make() {}
    }
  }
}
export function run() {
  Garage.Inner.Car.park();
  Garage.Inner.Car.make();
  Garage.Car.make();
}
`,
    }));
  });
  afterAll(() => done());

  it("lands each path on the Car of that namespace", () => {
    expect(reached(summary, "Garage.Inner.Car.park")).toHaveLength(1);
    expect(reached(summary, "Garage.Inner.Car.make")).toHaveLength(1);
    expect(reached(summary, "Garage.Car.make")).toHaveLength(1);
    expect(reached(summary, "Garage.Inner.Car.make")[0]).not.toEqual(reached(summary, "Garage.Car.make")[0]);
  });
});
