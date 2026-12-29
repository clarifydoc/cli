import { describe, it, expect } from "vitest";
import { goComposedType } from "./composed-type.js";

describe("the types a Go type is made of", () => {
  it.each([
    ["[]*Club", "slice", ["*Club"]],
    ["[3]Club", "slice", ["Club"]],
    ["[...]Club", "slice", ["Club"]],
    ["*Club", "pointer", ["Club"]],
    ["chanClub", "channel", ["Club"]],
    ["<-chan*Club", "channel", ["*Club"]],
    ["chan<-Club", "channel", ["Club"]],
    ["map[[2]Kit][]*Club", "map", ["[2]Kit", "[]*Club"]],
  ])("%s is a %s", (type, wrapper, parts) => {
    expect(goComposedType(type)).toEqual({ wrapper, parts });
  });

  it.each(["Club", "squad.Club", "Squad[Club]", "[size]Club", "map[Kit]", "map[]Club", "map[Kit", "<-Club", ""])("%s is none", (type) => {
    expect(goComposedType(type)).toBeNull();
  });
});
