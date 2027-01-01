/** The file reader in Rust gives what the TypeScript gives, to the byte, and holds no more for having read many files. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { manifestFor, pluginFor, regexSpecFor, REGISTERED_LANGUAGES } from "../extractors/registry.js";
import type { RegexLangSpec } from "../extractors/plugins/shared/regex-base.js";
import { C_STYLE_DOCS, HASH_DOCS } from "../extractors/shared/doc-comment-specs.js";
import type { FileAnalysis } from "../types/analysis.js";
import { ENGINE_UNITS, takeEngineDifferences } from "./engine-switch.js";
import { expectOfItsSources } from "./engine-testkit.js";
import { moduleLanguages } from "./file-reader-module.js";
import { REFUSED_DOCUMENTS } from "./file-reader-documents-testkit.js";
import { READER_CASES, readByPatterns, readerFile } from "./file-reader-testkit.js";
import { hasNativeModule } from "./native-module.js";
import { readerInRust, type RegexAnalysis, type RegexFile } from "./regex-file.js";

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

const stated = REGISTERED_LANGUAGES.filter((language) => manifestFor(language)?.readInRust);
const modules = [...new Set(stated.map((language) => manifestFor(language)!.readInRust!))];

it("Rust reads what a language says of itself, unless the run has switched a part of it off", () => {
  expect(stated.length).toBeGreaterThan(0);
  for (const language of stated) for (const ending of manifestFor(language)!.extensions) expect(readerInRust({ language, relativePath: `kit${ending}` }), language + ending).toBe(manifestFor(language)!.readInRust);
  expect(readerInRust({ language: "ruby", relativePath: "kit.rb" })).toBeUndefined();

  const [scss, file] = [pluginFor("scss")!, { language: "scss", relativePath: "kit.scss" } as const];
  for (const [key, part, feature] of [["treeSitter", { grammar: "scss" }, "tree-sitter:scss"], ["antlr", { grammar: "scss" }, "antlr"], ["regexTaint", {}, "taint"]] as const) {
    Object.assign(scss, { [key]: part });
    expect(readerInRust(file)).toBe("file-reader");
    vi.stubEnv("CLARIFYDOC_FEATURES", `no-${feature}`);
    expect(readerInRust(file), key).toBeUndefined();
    vi.unstubAllEnvs();
    Reflect.deleteProperty(scss, key);
  }
});

it("a file that is handed on is read in Rust where one module reads both languages", () => {
  const file = readerFile("kit.scss", "a");
  expect(readerInRust({ ...file, readAs: "graphql" })).toBe("file-reader");
  expect(readerInRust({ ...file, readAs: "batch" })).toBeUndefined();
  expect(readerInRust({ ...file, language: "batch", readAs: "graphql" })).toBeUndefined();
});

/** Of one file, honoured in Rust. A key that is honoured only for some values has a check of its value. */
const READ: Record<string, true | ((value: unknown, spec: RegexLangSpec) => boolean)> = {
  language: true,
  // With a grammar: the crate of the language has it, walks its trees and says which nodes count.
  grammar: true,
  functionsClasses: true,
  importsExports: true,
  dataSources: true,
  "calls.callNodeTypes": true,
  "calls.nestedScopeTypes": true,
  "calls.resolveCallName": true,
  apiCallRoots: true,
  dbCallRoots: true,
  // What a language with a grammar reads of the tree, the crate of the language has: a file there for each file of the plugin.
  ast: true,
  routes: true,
  dataMutations: true,
  moduleLocalsInScope: true,
  "calls.anonymousScopeTypes": true,
  "calls.argCountOf": true,
  "calls.argOriginsOf": true,
  "calls.argsOf": true,
  "calls.bindingPatterns": true,
  "calls.bindingSites": true,
  "calls.blockFunctionAt": true,
  "calls.boundAt": true,
  "calls.callbackArgNodeTypes": true,
  "calls.callbackBoundAt": true,
  "calls.classifyAutoImported": true,
  "calls.collectExtraCalls": true,
  "calls.declaredAt": true,
  "calls.declaredFunctionNames": true,
  "calls.destructuredFromCall": true,
  "calls.heldFunction": true,
  "calls.importedMapMember": true,
  "calls.indexOriginOf": true,
  "calls.isApiCallShape": true,
  "calls.keyOf": true,
  "calls.loadedCallName": true,
  "calls.nearerReceiver": true,
  "calls.noOverloads": true,
  "calls.ownExportOf": true,
  "calls.passedArguments": true,
  "calls.perNodeTypes": true,
  "calls.receiverReboundAt": true,
  "calls.receiverTypeOf": true,
  "calls.runsAtTopLevel": true,
  "calls.statedMember": true,
  "calls.throughVerbAt": true,
  securityInLiteral: true,
  securityBoundTemplate: true,
  securityPostScan: true,
  "complexity.parameterListNodes": true,
  "complexity.branchNodes": true,
  "complexity.logicalOps": true,
  "complexity.nestingNodes": true,
  "complexity.logicalOpNodes": true,
  // Comments of lines that begin with `#`, and those of C.
  docComments: (docs) => docs === HASH_DOCS || docs === C_STYLE_DOCS,
  "regexSpec.splitLines": true,
  "regexSpec.functionPatterns": true,
  "regexSpec.functionPatterns.pattern": true,
  "regexSpec.functionPatterns.isExported": true,
  "regexSpec.functionPatterns.isAsync": true,
  "regexSpec.functionPatterns.accept": true,
  "regexSpec.importPatterns": true,
  "regexSpec.importPatterns.pattern": true,
  "regexSpec.importPatterns.getSource": true,
  "regexSpec.importPatterns.getSpecifiers": true,
  "regexSpec.callPatterns": true,
  "regexSpec.callPatterns.pattern": true,
  "regexSpec.callPatterns.buildName": true,
  "regexSpec.callPatterns.replacesBaseline": (replaces) => replaces === true,
  "regexSpec.parseParam": true,
  "regexSpec.splitParams": true,
  "regexSpec.paramComments": true,
  "regexSpec.paramLines": true,
  "regexSpec.blockEnds": true,
  "regexSpec.blockStyle": (style) => style === "brace" || style === "indent",
  "regexSpec.postProcessFunctions": true,
  "regexSpec.topLevelCalls": true,
  // What a language reads with code of its own, its crate reads too: the port marks there say of which code.
  "regexSpec.extractRoutes": true,
  "regexSpec.extractClasses": true,
  "regexSpec.extractEntityRelations": true,
  "regexSpec.extractDataSources": true,
  "regexSpec.postProcessClasses": true,
  "regexSpec.extractImports": true,
  "regexSpec.extractParams": true,
  "regexSpec.parseReturnType": true,
  "regexSpec.inlineBodyColumn": true,
  "regexSpec.callSourceLines": true,
  "regexSpec.referenceParam": true,
  "regexSpec.extractDiBindings": true,
  "regexSpec.extractTypeAliases": true,
  "regexSpec.extractCollectionTypes": true,
  "regexSpec.extractAddressedTypes": true,
  "regexSpec.extractTestSuites": true,
  "regexSpec.extractEntryPoints": true,
  "regexSpec.extractModuleValues": true,
  "regexSpec.extractHttpClientRegistrations": true,
  "regexSpec.extractModuleBindings": true,
  "regexSpec.extractPackageVariables": true,
  "regexSpec.extractPackageClause": true,
  "regexSpec.extractPathArgCalls": true,
  "regexSpec.extractRequestAccess": true,
  "regexSpec.extractResponses": true,
  "regexSpec.extractPathReferences": true,
  "regexSpec.extractLocalTypes": true,
  "regexSpec.extractMessageHandlers": true,
  // How a program is read by its tree and its lines (native/file/file-program).
  "regexSpec.keywordsCaseSensitive": (isSensitive) => isSensitive === true,
  "regexSpec.callPatterns.claimsLeafAt": true,
  "regexSpec.callPatterns.memberCalls": true,
  "regexSpec.ownBlocks": true,
  "regexSpec.attributeLine": true,
  "regexSpec.indentBased": (isIndented) => isIndented === false,
  "regexSpec.functionPatterns.keywordNames": (keywords) => keywords === true,
  "regexSpec.postProcessKeepsStructure": (keeps) => keeps === true,
  // The crate of the language has the grammar and the walk.
  treeSitter: true,
  // A tree with an error is left to TypeScript, which asks this grammar then.
  antlr: true,
  regexTaint: true,
  regexControlFlow: true,
  securityRules: true,
  entities: true,
  predeclaredCalls: true,
  valuePathsNameNoType: true,
  skipSecurityScan: true,
  builtinTypes: true,
  transparentTypeWrappers: true,
  // Held against what the crate of the language says by scan-patterns.test.ts.
  testFilePatterns: true,
  packageRoots: true,
  folderRoleRoots: true,
  // What it makes of a file before it is read, the crate of the language makes of it too: `Spec::claim`, and the reading itself.
  preprocess: true,
  // It reads no class by a pattern: a language that has some reads its classes with code of its own.
  "regexSpec.classPatterns": (patterns, spec) => (patterns as unknown[]).length === 0 || spec.extractClasses !== undefined,
  "regexSpec.classPatterns.pattern": true,
  "regexSpec.classPatterns.getExtends": true,
  "regexSpec.classPatterns.kind": true,
  "regexSpec.propertyPatterns": (_patterns, spec) => spec.extractClasses !== undefined,
  "regexSpec.propertyPatterns.pattern": true,
  "regexSpec.propertyPatterns.build": true,
  // It takes only `//` for a comment that ends with its line, where it looks for functions.
  "regexSpec.lineCommentPrefixes": (prefixes, spec) => String(prefixes) === "//" || spec.functionPatterns.length === 0,
};
/** What is said in parts, each of which the crate has to know: `calls.callNodeTypes`. */
const IN_PARTS = new Set(["calls", "complexity"]);
/** Says which files are the language's, how it is read, or what is made of all files together: nothing the reader could miss. */
const NOT_OF_ONE_FILE = new Set([
  "regexSpec", "regexSpec.language", "regexSpec.extensions",
  "family", "extensions", "parsing", "readInRust", "namedFiles", "shebangInterpreter", "shebangInterpreterNames", "shebangScriptDirs", "preprocessStamp", "reachability",
  "migrationFiles", "testCommand", "projectCommands", "collectionElementOf", "composedTypeOf", "directoryScope", "importsNameDirectories", "packageDirectory", "importBindingNames",
  "packageManagers", "typesSpanFiles", "typePartsInDirectory", "directoryMemberName", "directoryNamesShared", "structuralMatch", "testSubjectAffixes", "generatedFilePatterns",
  "externalModulePrefixes", "frameworkImportHints", "frameworkRules", "activationFiles", "serviceConfig", "projectMarkers", "routeResolvers", "keepUncalledRoutes", "knownPackages",
  "grpcStubService", "grpcServiceOf",
  "packageEcosystems", "importsShareScope", "importLoadPaths", "partialPrefix", "importTarget", "apiContract", "requestSchema", "generatedClientRoleWords",
  "libraryNamespaces", "testDirectories", "resolveImport", "childModules", "importConfinement", "importedTypesShadow", "importedItemName", "seesRestrictedMember", "blockingCalls",
  "foreignBindings", "directoryIndexStems", "functionTypeParameters", "sourceDirs", "typesBeyondDirectory", "relativeTypeQualifiers", "memberBlocks", "pathCallTypesNeedScope",
  "libraryPartsNeedInterfaceInScope", "asyncResultTypes", "builtinMembers", "dispatchResolvers", "dispatchLanguages", "peeledTypeWrappers",
  "autoImports", "callArity", "callPathsFromHead", "candidateTypeUnions", "componentExtensions", "componentTags", "computedTypeText", "explicitSelfMembers", "foreignImportTarget",
  "importedFile", "importsBindNames", "lexicalCallScope", "lexicalClassRanges", "overloadedMembers", "ownObjectWords", "pathScopedExtensions", "platformSuffixes",
  "projectPasses", "readmitFiles", "recordChoice", "routerOutlet", "standardImport", "statesModuleNames", "statesServerListens", "tupleElementsOf", "typeOperators", "untypedReceiverMembers",
  // Asked again with the source in hand, where a graph of one function is drawn.
  "controlFlow",
]);

it.each(stated)("knows all that %s says of itself", (language) => {
  const said = new Map<string, unknown[]>();
  const say = (key: string, value: unknown) => said.set(key, [...(said.get(key) ?? []), value]);
  for (const [key, value] of Object.entries({ ...manifestFor(language), ...pluginFor(language) })) {
    if (IN_PARTS.has(key)) for (const [part, own] of Object.entries(value as object)) say(`${key}.${part}`, own);
    else if (value !== undefined) say(key, value);
  }
  const spec = regexSpecFor(language);
  for (const [key, value] of Object.entries(spec ?? {})) {
    if (value === undefined) continue;
    say(`regexSpec.${key}`, value);
    if (key.endsWith("Patterns")) for (const pattern of value as object[]) for (const [part, own] of Object.entries(pattern)) say(`regexSpec.${key}.${part}`, own);
  }
  const honoured = (key: string, value: unknown) => {
    const read = READ[key] ?? NOT_OF_ONE_FILE.has(key);
    return typeof read === "function" ? read(value, spec!) : read;
  };
  // A key named here is one that native/file does not know: teach it there, or say above that it is not of one file.
  expect([...said].filter(([key, values]) => !values.every((value) => honoured(key, value))).map(([key]) => key)).toEqual([]);
  // Left out, this one means calls that only a reader of a program with a tree looks for.
  if (spec?.functionPatterns.length && !pluginFor(language)!.treeSitter) expect(said.get("regexSpec.callPatterns.replacesBaseline")?.[0]).toBe(true);
});

describe.each(modules)("the module %s", (name) => {
  beforeEach((context) => context.skip(!hasNativeModule(name), `native/${name}.wasm is not built: node scripts/build-engine.mjs`));

  it("is built from the sources that stand here: node scripts/build-engine.mjs", async () => {
    await expectOfItsSources(name);
  });

  it("reads the languages that say so, and no other", () => {
    expect([...moduleLanguages(name)].sort()).toEqual(stated.filter((language) => manifestFor(language)!.readInRust === name).sort());
    expect(ENGINE_UNITS.files!.require).not.toThrow();
  });
});

describe("the file reader in Rust", () => {
  beforeEach((context) => context.skip(!hasNativeModule("file-reader"), "native/file-reader.wasm is not built: node scripts/build-engine.mjs"));
  afterEach(() => {
    vi.unstubAllEnvs();
    takeEngineDifferences();
  });

  const read = async (engine: string, file: RegexFile): Promise<RegexAnalysis> => {
    vi.stubEnv("CLARIFYDOC_ENGINE", engine);
    const reading = await readByPatterns(file);
    if (!("analysis" in reading)) throw new Error(`${file.relativePath} is not read`);
    return reading;
  };
  const text = ({ json }: RegexAnalysis): string => new TextDecoder().decode(json);

  it.each(Object.entries(READER_CASES))("gives the bytes of the TypeScript for %s", async (path, source) => {
    for (const json of [{ pretty: false }, { pretty: true }]) {
      const [ts, rust] = [await read("ts", readerFile(path, source, json)), await read("rust", readerFile(path, source, json))];
      expect(text(rust)).toBe(text(ts));
      expect(rust.analysis).toEqual(ts.analysis);
    }
    // Without the JSON the analysis is all there is, and it says nothing of what a writer would warn of.
    const bare = await read("both", readerFile(path, source));
    expect(bare).toEqual({ analysis: (await read("rust", readerFile(path, source))).analysis });
  });

  it("takes the path, the project and the declared test folders as they are, whatever signs they hold", async () => {
    const secret = READER_CASES["garage/secret.scss"]!;
    for (const [folder, declared] of [["b\na", ["b\na"]], ["a", ["b\na"]], ["b", ["b\na"]], ["a\0b", ["a\0b", "é\n3\n"]], ["é\n3\n", ["", "a\0b", "é\n3\n"]], ["", [""]], ["garage", []]] as const) {
      const file = { ...readerFile(`${folder}/secret.scss`, secret, { pretty: false }), projectId: "league\n1\n\0", testDirectories: declared };
      const { analysis } = await read("both", file);
      expect(analysis).toMatchObject({ filePath: `${folder}/secret.scss`, projectId: "league\n1\n\0" });
      expect(analysis.securityIssues!.some((issue) => issue.category === "hardcoded-secret")).toBe(!(declared as readonly string[]).includes(folder));
    }
  });

  it("takes the bytes of a file for its text, where they are UTF-8, and then asks for no text", async () => {
    vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
    const encoded = vi.spyOn(TextEncoder.prototype, "encodeInto");
    const secret = "\ufeff@mixin é($漢: '🏎') { @include lap; }\n";
    for (const [bytes, source, taken] of [[Buffer.from(secret), secret, true], [Buffer.from("@mixin a { b: '\xe9' }", "latin1"), "@mixin a { b: '\ufffd' }", false]] as const) {
      expect(bytes.toString("utf8")).toBe(source);
      const file = readerFile("garage/bytes.scss", source, { pretty: false });
      const plain = text(await read("rust", file));
      encoded.mockClear();
      const asked = vi.fn(() => source);
      const reading = await readByPatterns(Object.defineProperty({ ...file }, "source", { get: asked, enumerable: true }), undefined, bytes);
      expect(asked.mock.calls.length > 0).toBe(!taken);
      expect(text(reading as RegexAnalysis)).toBe(plain);
      expect(encoded.mock.calls.some(([given]) => given === source)).toBe(!taken);
    }
    encoded.mockRestore();
  });

  it.each(Object.entries(REFUSED_DOCUMENTS))("refuses or hands on %s as the TypeScript does", async (path, source) => {
    const of = (engine: string) => {
      vi.stubEnv("CLARIFYDOC_ENGINE", engine);
      return readByPatterns(readerFile(path, source));
    };
    expect(await of("rust")).toEqual(await of("ts"));
    expect("refused" in (await of("both"))).toBe(path !== "garage/subscription.yaml");
  });

  it("leaves a file that it cannot read to the TypeScript, which says what is wrong with it", async () => {
    const nested = readerFile("garage/nested.yaml", `openapi: 3.0.0\nx-kit: ${"[".repeat(15_000)}${"]".repeat(15_000)}\npaths: { /clubs: { get: {} } }\n`);
    const said: string[] = [];
    vi.stubEnv("CLARIFYDOC_ENGINE", "rust");
    await expect(readByPatterns(nested, (message) => void said.push(message))).rejects.toThrow(RangeError);
    expect(said.join()).toContain("it is nested too deep");
    vi.stubEnv("CLARIFYDOC_ENGINE", "both");
    await expect(readByPatterns(nested)).rejects.toThrow("both fail");
  });

  it("finds something of each kind in these cases", async () => {
    const all: FileAnalysis[] = [];
    for (const [path, source] of Object.entries(READER_CASES)) all.push((await read("rust", readerFile(path, source))).analysis);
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

  it("keeps one instance, whose memory many files do not grow, and lets go of one that a giant grew", async () => {
    const files = Object.entries(READER_CASES).map(([path, source]) => readerFile(path, source, { pretty: true }));
    for (const file of files) await read("rust", file);
    const instances = memories.length;
    const size = memories.at(-1)!.buffer.byteLength;
    for (let round = 0; round < 100; round++) for (const file of files) await read("rust", file);
    expect(memories.length).toBe(instances);
    expect(memories.at(-1)!.buffer.byteLength).toBe(size);

    const giant = readerFile("garage/giant.scss", ".a { b: goal(1); }\n".repeat(600_000));
    expect((await read("rust", giant)).analysis.lineCount).toBe(600_000);
    expect(memories.at(-1)!.buffer.byteLength).toBeGreaterThan(32 << 20);
    await read("rust", files[0]!);
    expect(memories.length).toBe(instances + 1);
    expect(memories.at(-1)!.buffer.byteLength).toBeLessThanOrEqual(size);
  });
});
