/** The file reader in Rust gives what the TypeScript gives, to the byte, and holds no more for having read many files. */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFor, REGISTERED_LANGUAGES } from "../extractors/registry.js";
import type { FileAnalysis } from "../types/analysis.js";
import { ENGINE_UNITS, takeEngineDifferences } from "./engine-switch.js";
import { moduleLanguages } from "./file-reader-module.js";
import { READER_CASES, readerFile } from "./file-reader-testkit.js";
import { hasNativeModule, nativeModule } from "./native-module.js";
import { readRegexFile, readsInOneCall, type RegexFile, type RegexReading } from "./regex-file.js";

const { memories } = vi.hoisted(() => ({ memories: [] as WebAssembly.Memory[] }));
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  return {
    ...real,
    nativeInstance: (...given: Parameters<typeof real.nativeInstance>) => {
      const instance = real.nativeInstance(...given);
      memories.push(instance.exports.memory);
      return instance;
    },
  };
});

interface Native {
  sourcesHash(root: string, name: string): string;
  stampOf(module: WebAssembly.Module): string | null;
}
// Plain JavaScript that a script runs; a variable path keeps tsc out of it.
const nativePath = "../../scripts/native-readers.mjs";
const native = (await import(/* @vite-ignore */ nativePath)) as Native;

const stated = REGISTERED_LANGUAGES.filter((language) => manifestFor(language)?.readInRust);

it("a language says that Rust reads it only where nothing but its patterns does", () => {
  expect(stated.length).toBeGreaterThan(0);
  for (const language of stated) expect(readsInOneCall(language, `kit.${language}`), language).toBe(true);
  expect(readsInOneCall("typescript", "kit.ts")).toBe(false);
  expect(readsInOneCall("ruby", "kit.rb")).toBe(false);
});

describe("the file reader in Rust", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-reader"), "native/file-reader.wasm is not built: node scripts/build-engine.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  const read = (engine: string, file: RegexFile): RegexReading => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    return readRegexFile(file, (message) => { throw new Error(message); });
  };
  const text = ({ json }: RegexReading): string => new TextDecoder().decode(json);

  it("is built from the sources that stand here: node scripts/build-engine.mjs", () => {
    expect(native.stampOf(nativeModule("file-reader"))).toBe(native.sourcesHash(resolve(import.meta.dirname, "../.."), "file-reader"));
  });

  it("reads the languages that say so, and no other", () => {
    expect([...moduleLanguages()].sort()).toEqual([...stated].sort());
    expect(ENGINE_UNITS.files!.require).not.toThrow();
  });

  it.each(Object.entries(READER_CASES))("gives the bytes of the TypeScript for %s", (path, source) => {
    for (const json of ["compact", "indented"] as const) {
      const [ts, rust] = [read("ts", readerFile(path, source, json)), read("rust", readerFile(path, source, json))];
      expect(text(rust)).toBe(text(ts));
      expect(rust.analysis).toEqual(ts.analysis);
    }
    // Without the JSON the analysis is all there is, and it says nothing of what a writer would warn of.
    const bare = read("both", readerFile(path, source));
    expect(bare).toEqual({ analysis: read("rust", readerFile(path, source)).analysis });
  });

  it("takes the path, the project and the declared test folders as they are, whatever signs they hold", () => {
    const secret = READER_CASES["garage/secret.scss"]!;
    for (const [folder, declared] of [["b\na", ["b\na"]], ["a", ["b\na"]], ["b", ["b\na"]], ["a\0b", ["a\0b", "é\n3\n"]], ["é\n3\n", ["", "a\0b", "é\n3\n"]], ["", [""]], ["garage", []]] as const) {
      const file = { ...readerFile(`${folder}/secret.scss`, secret, "compact"), projectId: "league\n1\n\0", testDirectories: declared };
      const { analysis } = read("both", file);
      expect(analysis).toMatchObject({ filePath: `${folder}/secret.scss`, projectId: "league\n1\n\0" });
      expect(analysis.securityIssues!.some((issue) => issue.category === "hardcoded-secret")).toBe(!(declared as readonly string[]).includes(folder));
    }
  });

  it("finds something of each kind in these cases", () => {
    const all: FileAnalysis[] = Object.entries(READER_CASES).map(([path, source]) => read("rust", readerFile(path, source)).analysis);
    const some = (what: (a: FileAnalysis) => unknown): void => expect(all.some(what)).toBe(true);
    some((a) => a.imports.some((i) => i.rewritten && i.source === "a/pitch/lines"));
    some((a) => a.imports.some((i) => i.rewritten && i.source === "a/pitch/x\x001\x00away"));
    some((a) => a.frameworks.length > 0);
    some((a) => a.functions[0]?.name === "<setup>");
    some((a) => a.functions.some((f) => f.params.some((p) => p.defaultValue)));
    some((a) => a.typeReferences?.length);
    some((a) => a.complexities?.some((c) => c.complexity > 5));
    some((a) => a.generated && a.vendored);
    some((a) => a.minified);
    some((a) => a.securityIssues?.length);
    // A declared test folder is told from the others.
    const kinds = (path: string): string[] => all.find((a) => a.filePath === path)!.securityIssues!.map((issue) => issue.category);
    expect(kinds("garage/secret.scss")).toEqual(["hardcoded-secret", "eval-exec", "todo-fixme"]);
    expect(kinds("drills/secret.scss")).toEqual(["todo-fixme"]);
  });

  it("keeps one instance, whose memory many files do not grow, and lets go of one that a giant grew", () => {
    const files = Object.entries(READER_CASES).map(([path, source]) => readerFile(path, source, "indented"));
    for (const file of files) read("rust", file);
    const instances = memories.length;
    const size = memories.at(-1)!.buffer.byteLength;
    for (let round = 0; round < 100; round++) for (const file of files) read("rust", file);
    expect(memories.length).toBe(instances);
    expect(memories.at(-1)!.buffer.byteLength).toBe(size);

    const giant = readerFile("garage/giant.scss", ".a { b: goal(1); }\n".repeat(600_000));
    expect(read("rust", giant).analysis.lineCount).toBe(600_000);
    expect(memories.at(-1)!.buffer.byteLength).toBeGreaterThan(32 << 20);
    read("rust", files[0]!);
    expect(memories.length).toBe(instances + 1);
    expect(memories.at(-1)!.buffer.byteLength).toBeLessThanOrEqual(size);
  });
});
