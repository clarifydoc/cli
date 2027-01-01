import { beforeEach, describe, expect, it } from "vitest";
import { parseErrorsOf } from "../../../core/coverage.js";
import { expectOfItsSources } from "../../../core/engine-testkit.js";
import { moduleLanguages, readWithModule } from "../../../core/file-reader-module.js";
import { analyzeFileOutcome } from "../../../core/file-analyzer.js";
import { readerFile } from "../../../core/file-reader-testkit.js";
import { hasNativeModule } from "../../../core/native-module.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import type { FileAnalysis, Language } from "../../../types/analysis.js";
import { REGISTERED_LANGUAGES, manifestFor } from "../../registry.js";

const PAGE = "export const Page = ({ club }) => <Card title={`é⚽ ${club.name}`}>{club.players?.map((p) => <li key={p.id}>{p.name}</li>)}</Card>;\n";
const TYPED = "export abstract class Garage<T extends Car = Car> {\n  constructor(private readonly cars: T[]) {}\n  first = <U,>(of: U) => of as unknown as T\n  @park() abstract open(): void;\n}\n";
const TEXTS: [path: string, language: "typescript" | "javascript", text: string][] = [
  ["club/page.tsx", "typescript", PAGE],
  ["club/page.jsx", "javascript", PAGE],
  ["club/cast.ts", "typescript", "const club = <Club>found;\n"],
  ["club/cast.tsx", "typescript", "const club = <Club>found;\n"],
  ["garage/garage.ts", "typescript", TYPED],
  ["garage/garage.tsx", "typescript", TYPED],
  ["garage/garage.js", "javascript", TYPED],
  ["club/broken.ts", "typescript", "run(club;\nconst goals = '🏟️⚽é\n}} league { name: \"é\" ]\nfunction (\n"],
  ["club/broken.js", "javascript", "if (club { goal('🏟️') ;\nclass { #é = <a></b> }\n"],
];

/** Files that one side of the seam says something of, or that a preparation hands on in another shape. */
const HANDED: [what: string, path: string, text: string][] = [
  ["modules that the project calls by another name", "club/kick.ts", 'import { kick } from "@pitch/kick";\nimport { pass } from "./pass";\nimport vue from "vue";\nconst kit = require("@pitch/kit");\nvi.mock("@pitch/ball");\nkick(pass, kit);\n'],
  ["a component whose markup uses its names", "club/Match.vue", '<template><Card :kit="kit" /></template>\n<script setup lang="ts">\nimport Card from "@pitch/Card.vue"\nimport { kit } from "./kit"\n</script>\n'],
  ["a component with two scripts", "club/Away.vue", '<script>\nexport default { name: "Away" }\n</script>\n<script setup>\nimport { goal } from "./goal"\ngoal()\n</script>\n'],
  // The grammar is that of the ending of the file, and that is none with JSX.
  ["a component with JSX in its script", "club/Home.vue", '<script setup lang="tsx">\nconst page = <Card kit={1}>{"home"}</Card>\nconst size = 1\n</script>\n'],
  ["a script with a component in it", "club/page.jsx", PAGE],
];

/** Texts that stand in one another: what is written before the middle of each, the middle, what is written behind it, and how many levels of the tree one is. */
const NESTED: [what: string, levels: number, before: [string, string], middle: string, after: [string, string]][] = [
  ["a chain of calls", 2, ["", "club"], "", [".kick()", ";"]],
  ["a sum", 1, ["", "const goals = 1"], "", [" + club", ";"]],
  ["blocks", 1, ["{ ", ""], "kick();", [" }", ""]],
  ["calls of a call", 2, ["kick(", "const club = "], "1", [")", ";"]],
  ["callbacks", 5, ["run((club) => {\n", ""], "kick(club);", ["});\n", ""]],
  ["functions", 2, ["function play() {\n", ""], "kick();", ["}\n", ""]],
  ["conditions", 2, ["if (club) kick(); else ", ""], "pass();", ["", ""]],
  ["objects", 2, ["{ a: ", "export const kit = "], "1", [" }", ";"]],
  ["a pattern of a parameter", 2, ["{ a: ", "function play("], "b", [" }", ") { b(); }"]],
  ["types", 2, ["Array<", "function play(kit: "], "Club", [">", ") { kit.find(1); }"]],
  ["elements", 1, ["<Club>", "const Page = () => "], "é", ["</Club>", ";"]],
  ["templates", 2, ["`${", "fetch("], "club", ["}`", ");"]],
];

/** What both sides say of a file before its parts are read. */
const frameOf = ({ language, lineCount, imports, exports, mockedModules, parseErrors, frameworks, minified, generated }: FileAnalysis): unknown =>
  JSON.parse(JSON.stringify({ language, lineCount, imports, exports, mockedModules, parseErrors, frameworks, minified, generated }));

/** What TypeScript makes of a file, or why it leaves it. */
async function inTypeScript(path: string, text: string): Promise<FileAnalysis | string> {
  const { absolutePath, projectRoot, tsconfigAliases, projectId, language } = readerFile(path, text);
  const outcome = await analyzeFileOutcome({
    file: { absolutePath, relativePath: path, language }, sourceText: text, projectRoot, tsconfigAliases: tsconfigAliases!, projectId,
    frameworkIds: [], outputOpts: { outputDir: projectRoot, pretty: false }, verbose: false, deferWrite: true, reportSkips: true,
  });
  if (!outcome) throw new Error(`${path} is not read`);
  return "skipped" in outcome ? outcome.skipped : outcome.analysis;
}

describe("the trees of file-javascript.wasm", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-javascript"), "native/file-javascript.wasm is not built: node scripts/build-engine.mjs"));

  it("come from the sources that stand here: node scripts/build-engine.mjs", async () => {
    await expectOfItsSources("file-javascript");
  });

  it("are those of the languages that name the module", () => {
    expect([...moduleLanguages("file-javascript")].sort()).toEqual(["javascript", "typescript"]);
    expect(REGISTERED_LANGUAGES.filter((language: Language) => manifestFor(language)?.readInRust === "file-javascript").sort()).toEqual(["javascript", "typescript"]);
  });

  it.each(TEXTS)("have the errors that TypeScript finds in %s", async (path, language, text) => {
    const reading = readWithModule("file-javascript", { ...readerFile(path, text), language });
    if (!("analysis" in reading)) throw new Error("it is not read");
    expect(reading.analysis.language).toBe(language);
    expect(reading.analysis.parseErrors ?? null).toEqual(parseErrorsOf(await parseSource(text, language, path), text.length));
  });

  it.each(HANDED)("are those of %s", async (_, path, text) => {
    const reading = readWithModule("file-javascript", readerFile(path, text));
    if (!("analysis" in reading)) throw new Error("it is not read");
    expect(frameOf(reading.analysis)).toEqual(frameOf((await inTypeScript(path, text)) as FileAnalysis));
  });

  it("have the names that the project gives to modules", () => {
    const [, path, text] = HANDED[0]!;
    const reading = readWithModule("file-javascript", readerFile(path, text));
    const imports = "analysis" in reading ? reading.analysis.imports : [];
    expect(imports.map(({ source, rewritten }) => [source, rewritten ?? false])).toEqual([["a/pitch/kick", true], ["./pass", false], ["vue", false], ["a/pitch/kit", true]]);
  });

  it("are not made of a file that is none of the language, for the reason that TypeScript gives", async () => {
    const [path, text] = ["club/club_de.ts", '<?xml version="1.0"?>\n<!DOCTYPE TS>\n<TS version="2.1"></TS>\n'];
    const reading = readWithModule("file-javascript", readerFile(path, text));
    expect(reading).toEqual({ refused: await inTypeScript(path, text) });
  });

  it.each(NESTED)("are read as deep as they may be, and no deeper: %s", (_, levels, [open, before], middle, [close, behind]) => {
    const deep = (count: number) => () => readWithModule("file-javascript", readerFile("club/deep.tsx", `${before}${open.repeat(count)}${middle}${close.repeat(count)}${behind}`));
    expect(deep(Math.floor(1_900 / levels))()).toHaveProperty("analysis.language", "typescript");
    expect(deep(20_000)).toThrow("it is nested too deep");
    // The next file is read by a new instance.
    expect(deep(1)()).toHaveProperty("analysis.language", "typescript");
  });
});
