import { expect, it } from "vitest";
import { placesOf } from "./mentions.js";

it("a name stands for itself where no letter, digit, `_` or `$` is beside it", () => {
  expect([...placesOf("kit kits $kit kit2 a.kit(kit) kité équipe équipes", ["kit", "équipe", "kit", "car"])]).toEqual([
    ["kit", [0, 21, 25, 30]],
    ["équipe", [35]],
    ["car", []],
  ]);
});
