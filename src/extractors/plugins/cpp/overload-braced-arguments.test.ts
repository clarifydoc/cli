/**
 * E-636: a braced list argument and a `std::make_tuple(…)` argument state their kinds; a braced list deduces no template
 * parameter (`const Range&`, `const std::tuple<T...>&`), so a call with one picks the `initializer_list` overload, and a
 * `make_tuple` argument picks the tuple overload, where the three overloads of one name used to tie.
 */
import { describe, expect, it } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";
import { cppMeta } from "./meta.js";
import { argFit, BRACED_LIST, NOT_FROM_BRACED_LIST } from "../../../core/overload-args.js";

const header = `#pragma once
#include <initializer_list>
#include <string>
#include <tuple>
#include <vector>
namespace league {
struct Whistle { };
template <typename Range, typename Formatter>
std::string join(const Range& range, const std::string& sep, Formatter&& f) { return sep; }
template <typename T, typename Formatter>
std::string join(std::initializer_list<T> list, const std::string& sep, Formatter&& f) { return sep; }
template <typename... T, typename Formatter>
std::string join(const std::tuple<T...>& value, const std::string& sep, Formatter&& f) { return sep; }
template <typename Range>
std::string join(const Range& range, const std::string& sep) { return sep; }
template <typename T>
std::string join(std::initializer_list<T> list, const std::string& sep) { return sep; }
template <typename... T>
std::string join(const std::tuple<T...>& value, const std::string& sep) { return sep; }
}
`;

const caller = `#include "league.h"
using namespace league;
std::string lineup(const std::string& captain) { return join({"keeper", captain, "striker"}, "-", Whistle()); }
std::string pair(const std::string& captain) { return join(std::make_tuple(1, captain), "-", Whistle()); }
std::string bench(const std::vector<std::string>& subs) { return join(subs, "-", Whistle()); }
std::string short_lineup(const std::string& captain) { return join({"keeper", captain}, "-"); }
std::string short_pair(const std::string& captain) { return join(std::make_tuple(1, captain), "-"); }
`;

describe("C++ braced list and make_tuple arguments", () => {
  it("picks the initializer_list overload for a braced list and the tuple overload for make_tuple", async () => {
    const scan = await scanFiles({ "league.h": header, "main.cc": caller });
    try {
      const links = (scan.summary.symbolLinks ?? []).filter((l) => l.sourceFile === "main.cc" && l.callName === "join");
      const picked = (from: string): string[] => links.filter((l) => l.sourceSymbol === from).map((l) => l.targetSymbol ?? "");
      expect(picked("lineup")).toEqual(["join(std::initializer_list<T>,const std::string&,Formatter&&)"]);
      expect(picked("pair")).toEqual(["join(const std::tuple<T...>&,const std::string&,Formatter&&)"]);
      expect(picked("bench")).toEqual(["join(const Range&,const std::string&,Formatter&&)"]);
      expect(picked("short_lineup")).toEqual(["join(std::initializer_list<T>,const std::string&)"]);
      expect(picked("short_pair")).toEqual(["join(const std::tuple<T...>&,const std::string&)"]);
    } finally { await scan.done(); }
  });

  it("reads a parameter written as an initializer_list, whatever follows it", () => {
    const takes = cppMeta.calls!.bracedListType!;
    expect(takes("std::initializer_list<Element>list")).toBe(true);
    expect(takes("const std::initializer_list<T>&")).toBe(true);
    expect(takes("initializer_list<T>")).toBe(true);
    expect(takes("const Range&")).toBe(false);
    expect(takes("const std::tuple<T...>&")).toBe(false);
    expect(takes("std::vector<std::initializer_list<T>>")).toBe(false);
  });

  it("scores a braced list: never a deduced parameter, unknown otherwise", () => {
    const types = { ancestors: () => null };
    expect(argFit(BRACED_LIST, NOT_FROM_BRACED_LIST, types)).toBe(0);
    expect(argFit(BRACED_LIST, "vector<int>", types)).toBe(1);
    expect(argFit(BRACED_LIST, null, types)).toBe(1);
  });
});
