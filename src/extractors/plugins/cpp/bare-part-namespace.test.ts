import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { buildSymbolLinks } from "../../../core/symbol-linker.js";
import { ensureLanguagesLoaded } from "../../registry.js";
import type { FileAnalysis } from "../../../types/analysis.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const read = (src: string, rel: string): FileAnalysis => ({ ...extractWithRegex(src, rel, "cpp"), projectId: "root" });
const analyses = (files: Record<string, string>) => Object.entries(files).map(([rel, src]) => read(src, rel));
const linksOf = (files: Record<string, string>) =>
  buildSymbolLinks(analyses(files)).map((l) => `${l.sourceSymbol} ${l.callName} -> ${l.targetFile}:${l.targetSymbol}`).sort();

const header = (ns: string) => `#pragma once\nnamespace ${ns} {\nclass Club {\npublic:\n  void sign();\n  int rank();\n};\n}\n`;

describe("a part with no namespace joins the header class it opens", () => {
  const files = {
    "src/club.h": header("league"),
    "src/club.cc": '#include "club.h"\nusing namespace league;\nvoid Club::sign() { rank(); }\nint Club::rank() { return 1; }\n',
    "src/use.cc": '#include "club.h"\nvoid run() {\n  league::Club c;\n  c.sign();\n}\n',
  };
  it("is one class, in the header's namespace", () => {
    const fresh = analyses(files);
    buildSymbolLinks(fresh);
    expect(fresh.find((a) => a.filePath === "src/club.cc")!.classes.map((c) => c.namespace)).toEqual(["league"]);
  });
  it("links a typed local's call to the body", () => {
    expect(linksOf(files)).toContain("run c.sign -> src/club.cc:Club.sign");
  });
  it("keeps two namespaces' classes apart when the file opens one", () => {
    const decoy = {
      ...files,
      "src/other.h": header("referee"),
      "src/other.cc": '#include "other.h"\nusing namespace referee;\nvoid Club::sign() {}\n',
    };
    const out = analyses(decoy);
    buildSymbolLinks(out);
    expect(out.find((a) => a.filePath === "src/other.cc")!.classes.map((c) => c.namespace)).toEqual(["referee"]);
    expect(out.find((a) => a.filePath === "src/club.cc")!.classes.map((c) => c.namespace)).toEqual(["league"]);
  });
  it("leaves a part alone that opens no namespace of its class or includes no header declaring it", () => {
    const unrelated = {
      "src/club.h": header("league"),
      "src/club.cc": '#include "club.h"\nusing namespace referee;\nvoid Club::sign() {}\n',
      "src/lone.cc": 'using namespace league;\nvoid Club::rank() {}\n',
    };
    const out = analyses(unrelated);
    buildSymbolLinks(out);
    expect(out.find((a) => a.filePath === "src/club.cc")!.classes.map((c) => c.namespace)).toEqual([undefined]);
    expect(out.find((a) => a.filePath === "src/lone.cc")!.classes.map((c) => c.namespace)).toEqual([undefined]);
  });
});

describe("which namespace a bare part names", () => {
  const joined = (files: Record<string, string>, file: string) => {
    const out = analyses(files);
    buildSymbolLinks(out);
    return out.find((a) => a.filePath === file)!.classes.map((c) => c.namespace);
  };
  it("reads a nested namespace opened whole", () => {
    const files = {
      "src/club.h": "#pragma once\nnamespace league {\nnamespace cup {\nclass Club {\npublic:\n  void sign();\n};\n}\n}\n",
      "src/club.cc": '#include "club.h"\nusing namespace league::cup;\nvoid Club::sign() {}\n',
    };
    expect(joined(files, "src/club.cc")).toEqual(["league::cup"]);
  });
  it("reads a using-declaration that names the class", () => {
    const files = {
      "src/club.h": header("league"),
      "src/club.cc": '#include "club.h"\nusing league::Club;\nvoid Club::sign() {}\n',
    };
    expect(joined(files, "src/club.cc")).toEqual(["league"]);
  });
  it("does not place a part that opens another namespace's name", () => {
    const files = {
      "src/club.h": header("league"),
      "src/club.cc": '#include "club.h"\nusing referee::Club;\nvoid Club::sign() {}\n',
    };
    expect(joined(files, "src/club.cc")).toEqual([undefined]);
  });
  it("tells two headers of one name apart by the path included", () => {
    const files = {
      "a/club.h": header("league"),
      "b/club.h": header("referee"),
      "src/club.cc": '#include "b/club.h"\nusing namespace league;\nvoid Club::sign() {}\n',
    };
    // The include names `b/club.h` (referee), which the file does not open: no placement, and no fallback to the stem pair.
    expect(joined(files, "src/club.cc")).toEqual([undefined]);
  });
});
