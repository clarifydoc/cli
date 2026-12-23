/**
 * An inline member calling its own name with an argument count it cannot take (`IsHome(transfer_.kind,
 * transfer_.var)` inside `IsHome(const Transfer&)`) is no recursion: it reaches the overload the class declares beside it
 * and defines out of line in its source file, the one definition there that takes the count.
 */
import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";
import { readCpp } from "./antlr.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp", undefined, readCpp(src)), projectId: "root" });

const header = `#ifndef LEAGUE_CLUB_H_
#define LEAGUE_CLUB_H_

namespace league {

enum class Kind { Home, Away };

struct Var {
  int index;
};

struct Transfer {
  Kind kind;
  Var var;
};

struct Club {
  int GetIndex(const Var&) const;

  bool IsHome(Kind kind, const Var&) const;
  bool IsHome(const Transfer& transfer_) const {
    return IsHome(transfer_.kind, transfer_.var);
  }
};

}  // namespace league

#endif
`;

const source = `#include "league/club.h"

namespace league {

int Club::GetIndex(const Var& var) const {
  return var.index;
}

bool Club::IsHome(Kind kind, const Var& var) const {
  return kind == Kind::Home && GetIndex(var) > 0;
}

}  // namespace league
`;

describe("C++ call of an out-of-line overload", () => {
  it("an inline member's call of its own name it cannot take reaches the definition in the source file", () => {
    const links = buildSymbolLinks([read(header, "include/league/club.h"), read(source, "src/club.cc")])
      .filter((l) => l.sourceFile === "include/league/club.h" && l.callName === "IsHome")
      .map((l) => `${l.sourceLine} -> ${l.targetFile}:${l.targetLine}`);
    expect(links).toEqual(["22 -> src/club.cc:9"]);
  });

  it("beside a real recursion on its line, the call it cannot take still reaches the source file", () => {
    const both = header.replace("return IsHome(transfer_.kind, transfer_.var);", "return IsHome(transfer_.kind, transfer_.var) || IsHome(transfer_);");
    const links = buildSymbolLinks([read(both, "include/league/club.h"), read(source, "src/club.cc")])
      .filter((l) => l.sourceFile === "include/league/club.h" && l.callName === "IsHome")
      .map((l) => `${l.sourceLine} -> ${l.targetFile}:${l.targetLine}`);
    expect(links.sort()).toEqual(["22 -> include/league/club.h:21", "22 -> src/club.cc:9"]);
  });
});
