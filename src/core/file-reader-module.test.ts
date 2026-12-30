/** The file reader in Rust gives what the TypeScript gives, to the byte, and holds no more for having read many files. */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFor, pluginFor, regexSpecFor, REGISTERED_LANGUAGES } from "../extractors/registry.js";
import type { RegexLangSpec } from "../extractors/plugins/shared/regex-base.js";
import type { FileAnalysis } from "../types/analysis.js";
import { ENGINE_UNITS, takeEngineDifferences } from "./engine-switch.js";
import { moduleLanguages } from "./file-reader-module.js";
import { REFUSED_DOCUMENTS } from "./file-reader-documents-testkit.js";
import { READER_CASES, readerFile } from "./file-reader-testkit.js";
import { hasNativeModule, nativeModule } from "./native-module.js";
import { readRegexFile, readsInRust, type RegexAnalysis, type RegexFile } from "./regex-file.js";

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
  for (const language of stated) for (const ending of manifestFor(language)!.extensions) expect(readsInRust({ language, relativePath: `kit${ending}` }), language + ending).toBe(true);
  expect(readsInRust({ language: "ruby", relativePath: "kit.rb" })).toBe(false);
});

it("a file that is handed on is read in Rust where both languages are", () => {
  const file = readerFile("kit.scss", "a");
  expect(readsInRust({ ...file, readAs: "graphql" })).toBe(true);
  expect(readsInRust({ ...file, readAs: "batch" })).toBe(false);
  expect(readsInRust({ ...file, language: "batch", readAs: "graphql" })).toBe(false);
});

/** Of one file, honoured in Rust. A key that is honoured only for some values has a check of its value. */
const READ: Record<string, true | ((value: unknown, spec: RegexLangSpec) => boolean)> = {
  language: true,
  "regexSpec.functionPatterns": true,
  "regexSpec.functionPatterns.pattern": true,
  "regexSpec.importPatterns": true,
  "regexSpec.importPatterns.pattern": true,
  "regexSpec.importPatterns.getSource": true,
  "regexSpec.importPatterns.getSpecifiers": true,
  "regexSpec.callPatterns": true,
  "regexSpec.callPatterns.pattern": true,
  "regexSpec.callPatterns.buildName": true,
  "regexSpec.callPatterns.replacesBaseline": (replaces) => replaces === true,
  "regexSpec.parseParam": true,
  "regexSpec.blockEnds": true,
  "regexSpec.blockStyle": (style) => style === "brace" || style === "indent",
  "regexSpec.postProcessFunctions": true,
  "regexSpec.topLevelCalls": true,
  // What a language reads with code of its own, its crate reads too: the port marks there say of which code.
  "regexSpec.extractRoutes": true,
  "regexSpec.extractClasses": true,
  "regexSpec.extractEntityRelations": true,
  "regexSpec.extractDataSources": true,
  skipSecurityScan: true,
  // Held against what the crate of the language says by scan-patterns.test.ts.
  builtinTypes: true,
  testFilePatterns: true,
  packageRoots: true,
  folderRoleRoots: true,
  // What it makes of a file before it is read, the crate of the language makes of it too: `Spec::claim`, and the reading itself.
  preprocess: true,
  // It reads no class by a pattern, and takes only `//` for a comment that ends with its line, where it looks for functions.
  "regexSpec.classPatterns": (patterns) => (patterns as unknown[]).length === 0,
  "regexSpec.lineCommentPrefixes": (prefixes, spec) => String(prefixes) === "//" || spec.functionPatterns.length === 0,
};
/** Says which files are the language's, how it is read, or what is made of all files together: nothing the reader could miss. */
const NOT_OF_ONE_FILE = new Set([
  "regexSpec", "regexSpec.language", "regexSpec.extensions",
  "family", "extensions", "parsing", "readInRust",
  "packageEcosystems", "importsShareScope", "importLoadPaths", "partialPrefix", "importTarget", "apiContract", "requestSchema", "generatedClientRoleWords",
]);

it.each(stated)("knows all that %s says of itself", (language) => {
  const said = new Map<string, unknown[]>();
  const say = (key: string, value: unknown) => said.set(key, [...(said.get(key) ?? []), value]);
  for (const [key, value] of Object.entries({ ...manifestFor(language), ...pluginFor(language) })) if (value !== undefined) say(key, value);
  const spec = regexSpecFor(language)!;
  for (const [key, value] of Object.entries(spec)) {
    if (value === undefined) continue;
    say(`regexSpec.${key}`, value);
    if (key.endsWith("Patterns")) for (const pattern of value as object[]) for (const [part, own] of Object.entries(pattern)) say(`regexSpec.${key}.${part}`, own);
  }
  const honoured = (key: string, value: unknown) => {
    const read = READ[key] ?? NOT_OF_ONE_FILE.has(key);
    return typeof read === "function" ? read(value, spec) : read;
  };
  // A key named here is one that native/file does not know: teach it there, or say above that it is not of one file.
  expect([...said].filter(([key, values]) => !values.every((value) => honoured(key, value))).map(([key]) => key)).toEqual([]);
  // Left out, this one means calls that the reader does not look for.
  if (spec.functionPatterns.length > 0) expect(said.get("regexSpec.callPatterns.replacesBaseline")?.[0]).toBe(true);
});

describe("the file reader in Rust", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-reader"), "native/file-reader.wasm is not built: node scripts/build-engine.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  const read = (engine: string, file: RegexFile): RegexAnalysis => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const reading = readRegexFile(file, {}, (message) => { throw new Error(message); });
    if (!("analysis" in reading)) throw new Error(`${file.relativePath} is not read`);
    return reading;
  };
  const text = ({ json }: RegexAnalysis): string => new TextDecoder().decode(json);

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

  it("takes the bytes of a file for its text, where they are UTF-8", () => {
    vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
    const encoded = vi.spyOn(TextEncoder.prototype, "encodeInto");
    const secret = "\ufeff@mixin é($漢: '🏎') { @include lap; }\n";
    for (const [bytes, source, taken] of [[Buffer.from(secret), secret, true], [Buffer.from("@mixin a { b: '\xe9' }", "latin1"), "@mixin a { b: '\ufffd' }", false]] as const) {
      expect(bytes.toString("utf8")).toBe(source);
      const file = readerFile("garage/bytes.scss", source, "compact");
      const plain = text(read("rust", file));
      encoded.mockClear();
      const reading = readRegexFile(file, { bytes }, (message) => { throw new Error(message); });
      expect(text(reading as RegexAnalysis)).toBe(plain);
      expect(encoded.mock.calls.some(([given]) => given === source)).toBe(!taken);
    }
    encoded.mockRestore();
  });

  it.each(Object.entries(REFUSED_DOCUMENTS))("refuses or hands on %s as the TypeScript does", (path, source) => {
    const of = (engine: string): unknown => {
      vi.stubEnv("CLARIFYDOC_ENGINE", engine);
      return readRegexFile(readerFile(path, source), {}, (message) => { throw new Error(message); });
    };
    expect(of("rust")).toEqual(of("ts"));
    expect("refused" in (of("both") as object)).toBe(path !== "garage/subscription.yaml");
  });

  it("leaves a file that it cannot read to the TypeScript, which says what is wrong with it", () => {
    const malformed = 'asyncapi: 2.0.0\nchannels: { a: { publish: { message: { $ref: "#/%zz" } } } }\n';
    const said: string[] = [];
    vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
    expect(() => readRegexFile(readerFile("garage/malformed.yaml", malformed), {}, (message) => said.push(message))).toThrow(URIError);
    expect(said.join()).toContain("malformed");
    vi.stubEnv("CLARIFYDOC_ENGINE", "both");
    expect(() => readRegexFile(readerFile("garage/malformed.yaml", malformed), {}, (message) => said.push(message))).toThrow(URIError);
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
    some((a) => a.classes.length && a.exports.length && a.entityRelations?.length);
    some((a) => a.routes.some((r) => r.auth && r.params && r.middleware.length > 1));
    some((a) => a.dataSources.length > 1);
    some((a) => a.routes.some((r) => r.contract && r.versions && r.deprecatedVersions) && a.routes.some((r) => r.filters));
    some((a) => a.routes.some((r) => r.params?.some((p) => p.ref)) && a.classes.some((c) => c.extends && c.implements.length > 1) && a.classes.some((c) => c.properties.some((p) => p.ref)));
    some((a) => a.classes.some((c) => c.properties.some((p) => p.isReadonly)) && a.typeReferences?.some((t) => t.usageKind === "implements"));
    some((a) => a.busContracts?.some((row) => row.topicSyntax && row.entity) && a.classes.length > a.exports.length && a.entityRelations?.length);
    some((a) => a.exports[0]?.name === "Coach" && a.classes[0]?.name === "Club");
    // A schema of a test declares entities and no route.
    expect(all.filter((a) => a.filePath === "drills/kit.graphql").map((a) => [a.routes.length, a.classes.length])).toEqual([[0, 1]]);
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
