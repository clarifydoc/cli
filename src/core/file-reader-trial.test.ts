/**
 * A language that refuses files and hands files on, in both engines: `kit`, which no release has. In Rust it is the
 * feature `trial` of native/file-reader, in TypeScript the plugin below.
 */
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RegexLangSpec } from "../extractors/plugins/shared/regex-base.js";
import { registerBuiltinTypes } from "../extractors/shared/builtin-types.js";
import type { Language } from "../types/analysis.js";
import type { LanguagePluginManifest, LanguagePluginMeta, PreprocessOutcome } from "../types/language-plugin.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { readerFile } from "./file-reader-testkit.js";
import { hasNativeModule, nativeModule } from "./native-module.js";
import { readPreparedFile } from "./regex-file.js";

const KIT = "kit" as Language;
const { plugin, preprocess } = vi.hoisted(() => {
  const preprocess = vi.fn((source: string): PreprocessOutcome | { skip: string } | null => {
    const first = source.split(/\r?\n/)[0]!.replace(/^[/# ]+/, "");
    if (first === "kit") return null;
    const asked = first.startsWith("read as ") ? first.slice("read as ".length) : undefined;
    return asked === undefined ? { skip: `no kit list: "${first}"` } : { sourceText: source, language: asked as Language };
  });
  const spec = { language: "kit", extensions: [".kit"], functionPatterns: [], classPatterns: [], importPatterns: [], lineCommentPrefixes: ["//"] };
  return { preprocess, plugin: { language: "kit", parsing: "regex", readInRust: true, extensions: [".kit"], skipSecurityScan: true, regexSpec: spec, preprocess } };
});
vi.mock("../extractors/registry.js", async (original) => {
  const real = await original<typeof import("../extractors/registry.js")>();
  const kit = plugin as unknown as LanguagePluginManifest & LanguagePluginMeta & { regexSpec: RegexLangSpec };
  const pluginFor = (language: Language) => (language === kit.language ? kit : real.pluginFor(language));
  const manifestFor = (language: Language) => (language === kit.language ? kit : real.manifestFor(language));
  const regexSpecFor = (language: Language) => (language === kit.language ? kit.regexSpec : real.regexSpecFor(language));
  return { ...real, EXTENSION_TO_LANGUAGE: { ...real.EXTENSION_TO_LANGUAGE, ".kit": kit.language }, pluginFor, manifestFor, regexSpecFor };
});
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  return { ...real, hasNativeModule: () => real.hasNativeModule("file-reader-trial"), nativeModule: () => real.nativeModule("file-reader-trial") };
});
registerBuiltinTypes(KIT, new Set(["Boot"]));

// Plain JavaScript that a script runs; a variable path keeps tsc out of it.
const nativePath = "../../scripts/native-readers.mjs";
const native = (await import(/* @vite-ignore */ nativePath)) as { sourcesHash(root: string, name: string): string; stampOf(module: WebAssembly.Module): string | null };

describe("a language that looks at a file before it reads it", () => {
  beforeEach((context) => {
    context.skip(!hasNativeModule("file-reader"), "native/file-reader-trial.wasm is not built: node scripts/build-engine.mjs file-reader-trial");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  const read = async (engine: string, source: string) => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const file = { ...readerFile("garage/away.kit", source, "compact"), language: KIT };
    const flags = () => ({ minified: false, vendored: false, generated: false });
    return readPreparedFile(file, null, { flags }, async () => ({}), (message) => { throw new Error(message); });
  };
  /** The outcome, with the bytes of the JSON as text. */
  const shown = (outcome: Awaited<ReturnType<typeof read>>) => ("refused" in outcome ? outcome : { ...outcome, json: new TextDecoder().decode(outcome.json) });
  /** What both engines make of a file, each on its own and side by side. */
  const both = async (source: string, askedUnderRust = 0) => {
    preprocess.mockClear();
    const ts = shown(await read("ts", source));
    expect(preprocess).toHaveBeenCalledTimes(1);
    preprocess.mockClear();
    expect(shown(await read("rust", source))).toEqual(ts);
    expect(preprocess).toHaveBeenCalledTimes(askedUnderRust);
    expect(shown(await read("both", source))).toEqual(ts);
    if ("refused" in ts) return ts.refused;
    return ts.analysis;
  };

  it("is built from the sources that stand here: node scripts/build-engine.mjs file-reader-trial", () => {
    expect(native.stampOf(nativeModule("file-reader"))).toBe(native.sourcesHash(resolve(import.meta.dirname, "../.."), "file-reader-trial"));
  });

  it("reads its own", async () => {
    expect(await both("kit\nshirt\n")).toMatchObject({ language: "kit", filePath: "garage/away.kit", lineCount: 2, functions: [] });
  });

  it("refuses others for the same reason in both", async () => {
    expect(await both("")).toBe('no kit list: ""');
    expect(await both('a "b"\\ \u{1f3c6}\0é\nkit')).toBe('no kit list: "a "b"\\ \u{1f3c6}\0é"');
  });

  it("hands a file on to a language of the module, and what is searched for and is a type stays its own to say", async () => {
    const secret = "\n$api_key: 'Zx81kPq0vLw3TnB7';\n@mixin lap($a) { @include goal; }\n";
    expect(await both(`// read as scss${secret}`)).toMatchObject({ language: "scss", functions: [{ name: "lap" }] });
    expect(await both(`// read as scss${secret}`)).not.toHaveProperty("securityIssues");
    const schema = await both("# read as graphql\ntype Club {\n  boot: Boot\n  coach: Coach\n}\n");
    expect(schema).toMatchObject({ language: "graphql", classes: [{ name: "Club" }] });
    expect((schema as { typeReferences: Array<{ typeName: string }> }).typeReferences.map((type) => type.typeName)).toEqual(["Coach"]);
  });

  it("reads a file that is handed to its own language, and takes a line to end as the line does", async () => {
    expect(await both("read as kit\nshirt\n")).toMatchObject({ language: "kit", lineCount: 2 });
    expect(await both("kit\r\nshirt\r\n")).toMatchObject({ language: "kit", lineCount: 2 });
    expect(await both("# read as scss\r\n@mixin lap($a) { }\r\n")).toMatchObject({ language: "scss", functions: [{ name: "lap" }] });
    expect(await both("club\r\nkit")).toBe('no kit list: "club"');
    expect(await both("kit\r")).toBe('no kit list: "kit\r"');
  });

  it("hands a file on to a language that only TypeScript reads", async () => {
    expect(await both("# read as batch\ncall lap.bat\n", 1)).toMatchObject({ language: "batch" });
  });
});
