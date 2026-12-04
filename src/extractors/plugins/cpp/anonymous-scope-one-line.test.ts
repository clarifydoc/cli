import { beforeAll, describe, it, expect } from "vitest";
import { extractWithRegex } from "../../../core/regex-extractor.js";
import { ensureLanguagesLoaded } from "../../registry.js";

beforeAll(async () => {
  await ensureLanguagesLoaded(["cpp"]);
});

const SRC = [
  "namespace league { namespace { class Report { public: void print(); }; } }",
  "namespace league { namespace home { namespace { struct Kit { int shirt; }; } } }",
  "",
].join("\n");

describe("a one-line anonymous namespace keeps its enclosing scope", () => {
  const out = extractWithRegex(SRC, "league.cpp", "cpp");
  it("gives a class on the line a scope and no namespace", () => {
    const report = out.classes.find((c) => c.name === "Report")!;
    expect(report.fileLocal).toBe(true);
    expect(report.namespace).toBeUndefined();
    expect(report.scopeNamespace).toBe("league");
    const kit = out.classes.find((c) => c.name === "Kit")!;
    expect(kit.scopeNamespace).toBe("league::home");
  });
});
