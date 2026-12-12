/**
 * A file included in one arm of an `#if` (`tally_slow.inc`) opens `tally_internal` only for a helper further down. Its
 * top-level callers, a free function and an out-of-line member of the class, stand in no namespace of the file: a call
 * `tally_internal::Widen(x)` is looked up from the global namespace, never from the file's first namespace, where the
 * other arm's file (`tally_fast.inc`) declares a `Widen` the caller never sees. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const HEADER = `#pragma once
#include <cstdint>
namespace league {
class tally {
 public:
  constexpr tally(uint64_t v);
  constexpr explicit operator long long() const;
 private:
  uint64_t lo_;
};
namespace tally_internal {
constexpr int64_t Widen(uint64_t v) {
  return static_cast<int64_t>(v);
}
}  // namespace tally_internal
#if defined(LEAGUE_FAST_TALLY)
#include "lib/tally_fast.inc"
#else
#include "lib/tally_slow.inc"
#endif
}  // namespace league
`;
const FAST = `namespace tally_internal {
constexpr __int128 Widen(unsigned __int128 v) {
  return static_cast<__int128>(v);
}
}  // namespace tally_internal

constexpr int64_t High(unsigned __int128 v) {
  return static_cast<int64_t>(tally_internal::Widen(v) >> 64);
}
`;
const SLOW = `constexpr tally::tally(uint64_t v) : lo_(v) {}

constexpr tally::operator long long() const {
  return tally_internal::Widen(lo_);
}

inline int64_t Goals(tally t) {
  return tally_internal::Widen(Count(t));
}

namespace tally_internal {
constexpr int Spare(int v) { return v; }
}  // namespace tally_internal
`;

describe("a top-level caller of a file that opens a namespace further down", () => {
  it("looks a namespace-qualified call up from the global namespace", async () => {
    const { summary, done } = await scanFiles({
      "CMakeLists.txt": "project(league)\n",
      "lib/tally.h": HEADER,
      "lib/tally_fast.inc": FAST,
      "lib/tally_slow.inc": SLOW,
    });
    try {
      const rows = summary.symbolLinks.filter((l) => l.callName.endsWith("Widen"))
        .map((l) => `${l.sourceFile}:${l.sourceLine} -> ${l.targetFile}:${l.targetLine}`).sort();
      expect(rows.filter((r) => r.startsWith("lib/tally_slow.inc") && r.includes("tally_fast.inc"))).toEqual([]);
      expect(rows).toContain("lib/tally_fast.inc:8 -> lib/tally_fast.inc:2");
    } finally {
      await done();
    }
  });
});
