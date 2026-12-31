import { beforeEach, describe, expect, it } from "vitest";
import { expectOfItsSources } from "../../../core/engine-testkit.js";
import { moduleLanguages, readWithModule } from "../../../core/file-reader-module.js";
import { readerFile } from "../../../core/file-reader-testkit.js";
import { hasNativeModule } from "../../../core/native-module.js";
import { parseSource } from "../../../parsers/parser-manager.js";
import type { Language } from "../../../types/analysis.js";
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
  ["club/Match.vue", "typescript", "   \nconst kit = ref<Kit>()\n   "],
  ["club/broken.ts", "typescript", "run(club;\nconst goals = '🏟️⚽é\n}} league { name: \"é\" ]\nfunction (\n"],
  ["club/broken.js", "javascript", "if (club { goal('🏟️') ;\nclass { #é = <a></b> }\n"],
];

describe("the trees of file-javascript.wasm", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-javascript"), "native/file-javascript.wasm is not built: node scripts/build-engine.mjs"));

  it("come from the sources that stand here: node scripts/build-engine.mjs", async () => {
    await expectOfItsSources("file-javascript");
  });

  it("are read by nothing yet: no manifest names the module", () => {
    expect([...moduleLanguages("file-javascript")].sort()).toEqual(["javascript", "typescript"]);
    expect(REGISTERED_LANGUAGES.filter((language: Language) => manifestFor(language)?.readInRust === "file-javascript")).toEqual([]);
  });

  it.each(TEXTS)("have as many nodes as in TypeScript for %s", async (path, language, text) => {
    const tree = await parseSource(text, language, path);
    let nodes = 0;
    for (const open = [tree.rootNode]; open.length > 0; nodes++) open.push(...open.pop()!.children);
    expect(() => readWithModule("file-javascript", { ...readerFile(path, text), language })).toThrow(`${nodes} nodes, and nothing reads them yet`);
  });
});
