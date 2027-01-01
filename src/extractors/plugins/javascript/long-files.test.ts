import { expect, it } from "vitest";
import "../../registry.js"; // side effect: registers tree-sitter grammars
import { analyzeEach } from "../../../core/scan-testkit.js";

const many = (count: number, part: (i: number) => string): string => Array.from({ length: count }, (_, i) => part(i)).join("\n");

/** Values of many parts. In the tree, each is as deep as it is long. */
const longValues = (parts: number): Record<string, string> => ({
  sum: "'/clubs'" + many(parts, (i) => ` + b${i}`),
  choice: many(parts, (i) => `c${i} ? '/clubs/${i}' : `) + "'/clubs'",
  either: many(parts, (i) => `c${i} || `) + "'/clubs'",
});

it("a file with values of many parts is read to its end", async () => {
  const files = Object.fromEntries(
    Object.entries(longValues(20_000)).map(([kind, value]) => [
      `${kind}.ts`,
      `import { ref, watch } from 'vue';\napp.get('/club', (req, res) => {\n  const url = req.query.url || ${value};\n  res.redirect(url);\n});\nfunction load() {\n  const url = ${value};\n  fetch(url);\n  axios.get(${value});\n  axios({ url: ${value} });\n}`,
    ]),
  );
  for (const file of await analyzeEach(files, { language: "typescript" })) {
    expect(file.securityIssues?.map((issue) => issue.category)).toEqual(["open-redirect"]);
    expect(file.dataSources.length).toBeGreaterThan(0);
    expect(file.dataSources.every((source) => source.target?.startsWith("/clubs"))).toBe(true);
  }
});

