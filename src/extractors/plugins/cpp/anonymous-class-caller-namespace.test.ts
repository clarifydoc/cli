/**
 * A class defined inside `namespace league { namespace { … } }` records no namespace of its own (it has internal
 * linkage), only the scope around the anonymous one. Its inline members still stand in `league`: a bare call in them
 * (here the `Failed` a `CHECK_RESULT` macro's body writes) is looked up from `league` outwards and reaches
 * `league::Failed`, even in a file where another function states a namespace. (real-repo FP)
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

const RESULT = `#pragma once
namespace league {
enum class Result { Ok, Error };
inline bool Failed(Result r) { return r == Result::Error; }
#define CHECK_RESULT(expr) \\
  do {                     \\
    if (Failed(expr)) {    \\
      return Result::Error; \\
    }                      \\
  } while (0)
}  // namespace league
`;
const WRITER_H = `#pragma once
#include "result.h"
namespace league {
Result WriteRoster(int n);
}  // namespace league
`;
const WRITER = `#include "writer.h"

namespace league {

Result WriteHeader(int n) {
  return n > 0 ? Result::Ok : Result::Error;
}

namespace {

class Roster {
 public:
  Result Sign(int shirt) {
    CHECK_RESULT(Check(shirt));
    return Result::Ok;
  }

  Result Check(int shirt) {
    return shirt > 0 ? Result::Ok : Result::Error;
  }
};

}  // namespace

Result WriteRoster(int n) {
  Roster roster;
  return roster.Sign(n);
}

}  // namespace league
`;

describe("a member of a class in an anonymous namespace inside a named one", () => {
  it("looks a bare call up from the named namespace around it", async () => {
    const { summary, done } = await scanFiles({
      "CMakeLists.txt": "project(league)\n",
      "src/result.h": RESULT,
      "src/writer.h": WRITER_H,
      "src/writer.cc": WRITER,
    });
    try {
      const rows = summary.symbolLinks.filter((l) => l.callName === "Failed")
        .map((l) => `${l.sourceFile}:${l.sourceLine} ${l.sourceSymbol} -> ${l.targetFile}:${l.targetLine}`);
      expect(rows).toEqual(["src/writer.cc:14 Roster.Sign -> src/result.h:4"]);
    } finally {
      await done();
    }
  });
});
