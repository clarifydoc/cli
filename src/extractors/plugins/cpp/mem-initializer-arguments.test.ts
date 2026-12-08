/**
 * A constructor's member initializer (`: detail::Garage()`, `: Garage(size)`) passes its arguments like any call, so the
 * base constructor they fit is the one linked, not a tie over every constructor of the base.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const source = `namespace league {
namespace detail {
class Garage {
 public:
  Garage() noexcept {}
  Garage(int size) {}
  Garage(const Garage& other) {}
  Garage(Garage&& other) noexcept {}
};
}  // namespace detail
class Workshop : public detail::Garage {
 public:
  Workshop() noexcept
    : detail::Garage()
  {
  }
  Workshop(int size) : detail::Garage(size) {}
};
}  // namespace league
`;

describe("C++ member initializers pass their arguments", () => {
  it("links each base constructor call to the overload its arguments fit (real-repo FP)", async () => {
    const scan = await scanFiles({ "workshop.hpp": source });
    try {
      const links = (scan.summary.symbolLinks ?? [])
        .filter((l) => l.sourceFile === "workshop.hpp" && /Garage$/.test(l.callName))
        .map((l) => `${l.sourceLine} -> ${l.targetSymbol} ${l.confidence}`)
        .sort();
      expect(links).toEqual([
        "14 -> Garage.Garage() INFERRED",
        "17 -> Garage.Garage(int) INFERRED",
      ]);
    } finally { await scan.done(); }
  });
});
