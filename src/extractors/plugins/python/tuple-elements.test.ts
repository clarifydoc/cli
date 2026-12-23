import { describe, it, expect } from "vitest";
import { pythonTupleElements } from "./tuple-elements.js";

describe("what a Python return type unpacks to", () => {
  it.each([
    ["tuple[Club, Car]", ["Club", "Car"]],
    ["typing.Tuple[Club, dict[str, Car]]", ["Club", "dict[str, Car]"]],
    ["tuple[Club, tuple[Car, Bay]]", ["Club", "tuple[Car, Bay]"]],
    ["Optional[tuple[Club, Car]]", ["Club", "Car"]],
    ["tuple[Club, Car] | None", ["Club", "Car"]],
    ["Union[None, tuple[Club, Car]]", ["Club", "Car"]],
    ["\"tuple[Club, 'Car']\"", ["Club", "Car"]],
    ["tuple[Club, ...]", { each: "Club" }],
    ["list[Club]", { each: "Club" }],
    ["Optional[list[Club | None]]", { each: "Club | None" }],
  ])("%s", (type, elements) => {
    expect(pythonTupleElements(type)).toEqual(elements);
  });

  it.each(["Club", "tuple", "dict[str, Club]", "tuple[Club, *Rest]", "tuple[Club, Car] | tuple[Car, Club]", "tuple[Club, Car, ...]", ""])("states nothing for `%s`", (type) => {
    expect(pythonTupleElements(type)).toBeNull();
  });
});
