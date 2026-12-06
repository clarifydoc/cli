/**
 * A receiver declared with a library's or the language's own type (`std::string_view`, `String`) is that type's
 * value: the project's one method of the called name is a namesake, never its. A receiver without a stated type,
 * one typed by a project class, and a C# extension method on `string` keep their links.
 */
import { describe, it, expect } from "vitest";
import { buildSymbolLinks } from "./symbol-linker.js";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { analyzeEach } from "./scan-testkit.js";

async function linksOf(files: Record<string, string>, language: Language, file: string): Promise<string[]> {
  const analyses: FileAnalysis[] = await analyzeEach(files, { language });
  return buildSymbolLinks(analyses)
    .filter((l) => l.sourceFile === file && l.strategy?.startsWith("unique-global"))
    .map((l) => `${l.callName} -> ${l.targetFile}::${l.targetSymbol}`)
    .sort();
}

describe("unique-name guess on a receiver declared with a library type", () => {
  it("C++: a string_view parameter and local never reach a class template's method of the name", async () => {
    const links = await linksOf({
      "lib/bench.h": "#pragma once\nnamespace bench { template <class T> class Bench { public: void trim_tail(int n) noexcept { len_ -= n; } private: int len_; }; }\n",
      "app/desk.cc": [
        '#include "lib/bench.h"',
        "namespace bench {",
        "bool Strip(int* tree, std::string_view tail) {",
        "  tail.trim_tail(1);",
        "  return true;",
        "}",
        "bool Strip(int* left, int* right) {",
        '  std::string_view piece = "x";',
        "  piece.trim_tail(2);",
        "  return true;",
        "}",
        "}",
      ].join("\n"),
    }, "cpp", "app/desk.cc");
    expect(links).toEqual([]);
  });

  it("Pascal: a String parameter never reaches a project class's method of the name", async () => {
    const links = await linksOf({
      "src/Bench.pas": [
        "unit Bench;", "interface", "type", "  TBench = class", "  public", "    function Trim(const S: String): Integer;", "  end;", "implementation",
        "function TBench.Trim(const S: String): Integer; begin Result := 0; end;", "end.",
      ].join("\n"),
      "src/Desk.pas": [
        "unit Desk;", "interface", "type", "  TDesk = class", "  public", "    function Pick(const Path: String): Integer;", "  end;", "implementation",
        "function TDesk.Pick(const Path: String): Integer;", "begin", "  Result := Path.Trim('/');", "end;", "end.",
      ].join("\n"),
    }, "pascal", "src/Desk.pas");
    expect(links).toEqual([]);
  });

  it("C#: a string receiver keeps its extension method and loses a namesake class's method", async () => {
    const links = await linksOf({
      "src/Bench.cs": "namespace Club { public class Bench { public string Trim(string s) { return s; } } }\n",
      "src/Ext.cs": "namespace Club { public static class StringExt { public static string ToSlug(this string s) { return s; } } }\n",
      "src/Desk.cs": [
        "namespace Club {",
        "  public class Desk {",
        "    public string Pick(string name) {",
        "      var a = name.Trim();",
        "      return name.ToSlug();",
        "    }",
        "  }",
        "}",
      ].join("\n"),
    }, "csharp", "src/Desk.cs");
    expect(links).toEqual(["name.ToSlug -> src/Ext.cs::StringExt.ToSlug"]);
  });

  it("C++: a project typedef spelling a builtin leaf keeps the unique-name guess", async () => {
    const links = await linksOf({
      "lib/bench.h": "#pragma once\nclass Bench { public: void trim_tail(int n) { len_ -= n; } private: int len_; };\n",
      "app/desk.cc": [
        '#include "lib/bench.h"',
        "typedef Bench string_view;",
        "bool Strip(Bench& bench, string_view tail) {",
        "  bench.trim_tail(1);",
        "  tail.trim_tail(2);",
        "  return true;",
        "}",
      ].join("\n"),
    }, "cpp", "app/desk.cc");
    expect(links.filter((l) => l.startsWith("tail."))).toEqual(["tail.trim_tail -> lib/bench.h::Bench.trim_tail"]);
  });
});
