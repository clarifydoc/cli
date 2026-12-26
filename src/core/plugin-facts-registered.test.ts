import { posix } from "node:path";
import { describe, expect, it } from "vitest";
import type { FileAnalysis, Language } from "../types/analysis.js";
import { REGISTERED_LANGUAGES, isStandardImport, manifestFor, resolveImportByFiles } from "../extractors/registry.js";
import { isBuiltinType } from "../extractors/shared/builtin-types.js";
import { buildFilePathMap, isExternalPackage, resolveTarget } from "../extractors/shared/link-scoring.js";
import { extensionFamily, isFragmentExtension } from "../extractors/plugins/shared/path-utils.js";
import { libraryReceiverType, receiverTypeName } from "../extractors/shared/type-parser.js";
import { factsFor, hooksFor, loadedFactsFor, sharedFacts } from "./plugin-facts.js";

/**
 * Shared extractor files answer the linker from what the registry handed them. The table holds the same data for a
 * reader outside this process, so an answer worked out from the table must be the one those files give.
 */

const facts = REGISTERED_LANGUAGES.map((language) => ({ language, ...factsFor(language)!, ...loadedFactsFor(language)! }));
const every = (names: (f: (typeof facts)[number]) => Iterable<string> | undefined): string[] => [...new Set(facts.flatMap((f) => [...(names(f) ?? [])]))];

describe("the plugin facts beside what the registry hands to shared extractor files", () => {
  it("name the builtin types", () => {
    const names = [...every((f) => f.builtinTypes), "Kickoff"];
    for (const f of facts) expect(names.filter((name) => isBuiltinType(name, f.language)), f.language).toEqual(names.filter((name) => f.builtinTypes?.has(name)));
  });

  it("name the wrappers, the operators and the texts a library's type is read through", () => {
    const names = every((f) => [...(f.transparentTypeWrappers ?? []), ...(f.peeledTypeWrappers ?? []), ...(f.typeOperators ?? [])]);
    expect(names.length).toBeGreaterThan(10);
    for (const f of facts) {
      const [through, peeled] = [f.transparentTypeWrappers ?? [], f.peeledTypeWrappers ?? []];
      for (const name of names) {
        const type = `${name}<Kickoff>`;
        expect(receiverTypeName(type, f.language) === "Kickoff", `${f.language} ${type}`).toBe(through.includes(name));
        const none = f.computedTypeText?.test(type) || f.typeOperators?.includes(name);
        expect(libraryReceiverType(type, f.language), `${f.language} ${type}`).toBe(none ? null : through.includes(name) || peeled.includes(name) ? "Kickoff" : type);
      }
      for (const type of ["typeof kickoff", "Club['kit']", "Club"]) expect(libraryReceiverType(type, f.language), `${f.language} ${type}`).toBe(f.computedTypeText?.test(type) ? null : type);
    }
  });

  it("say how a nested type is spelled", () => {
    for (const f of facts) {
      const nested = f.nestedTypePaths ? f.nestedTypeSeparator ?? "::" : undefined;
      const dotted = nested === "." ? "League::Club" : undefined;
      expect(receiverTypeName("League::Club", f.language), f.language).toBe(nested === "::" ? "League::Club" : "Club");
      expect(receiverTypeName("League.Club", f.language), f.language).toBe(dotted ?? (f.ownerPathTypes && !f.ownerPathNamespaces ? "League.Club" : "Club"));
      expect(receiverTypeName("League.Club", f.language, true), f.language).toBe(dotted ?? (f.ownerPathTypes ? "League.Club" : "Club"));
    }
  });

  it("give each extension its family", () => {
    const families = new Set(facts.flatMap((f) => f.family ?? []));
    const extensions = [...Object.keys(sharedFacts.languageOfExtension), ...[...sharedFacts.fragmentExtensions.values()].flatMap((e) => [...e]), ".kickoff"];
    for (const extension of extensions) {
      const family = sharedFacts.familyOfExtension.get(extension.slice(1)) ?? null;
      expect(extensionFamily(`league/club${extension}`), extension).toBe(family);
      const owner = sharedFacts.languageOfExtension[extension];
      expect((owner && factsFor(owner)?.family) ?? null, extension).toBe(family);
      for (const f of families) expect(isFragmentExtension(f, extension), `${f} ${extension}`).toBe(sharedFacts.fragmentExtensions.get(f)?.has(extension) ?? false);
    }
  });

  it("rank the files of one name an import leaves the extension out of", () => {
    const { matchExtensions } = sharedFacts;
    for (const [i, extension] of matchExtensions.entries()) {
      const files = [".kickoff", ...matchExtensions.slice(i)].map((e) => `league/club${e}`).reverse();
      const map = new Map([...files, "league/match.kickoff"].map((path) => [path, path]));
      expect(resolveTarget("./club", "league/match.kickoff", map), extension).toBe(`league/club${extension}`);
    }
    expect(resolveTarget("./club", "league/match.kickoff", new Map([["league/club.kickoff", "league/club.kickoff"]]))).toBeNull();
  });

  it("say whose rules read an import: those of the language of the file's extension", () => {
    const sources = ["dart:core", "node:fs", "os", "java.util.List", "./club", "../league/club.js", "league/club", "league.club", "package:league/club.dart", "Club"];
    const hasFile = (path: string) => /(?:^|\/)club(?:\.\w+)?$/.test(path);
    let [standard, resolved] = [0, 0];
    for (const [extension, language] of Object.entries(sharedFacts.languageOfExtension)) {
      const { has } = factsFor(language)!;
      // The extension of a path in capitals is the same one.
      for (const file of [`league/match${extension}`, `league/match${extension.toUpperCase()}`]) for (const source of sources) {
        const isStandard = !!has.standardImport && hooksFor(language)!.standardImport!(file, source, hasFile);
        expect(isStandardImport(file, source, hasFile), `${file} ${source}`).toBe(isStandard);
        const target = has.resolveImportByFiles ? hooksFor(language)!.resolveImportByFiles!(file, source, undefined, hasFile) : undefined;
        expect(resolveImportByFiles(file, source, undefined, hasFile), `${file} ${source}`).toBe(target);
        if (isStandard) standard++;
        if (target) resolved++;
      }
    }
    expect([standard > 0, resolved > 0]).toEqual([true, true]);
    for (const file of ["bin/match", "league/match.kickoff"]) expect([isStandardImport(file, "os", hasFile), resolveImportByFiles(file, "./club", undefined, hasFile)]).toEqual([false, undefined]);
  });

  it("say by the file's extension whether a dotted import is only the path it spells", () => {
    const { ownImportRuleExtensions, languageOfExtension, sourceExtension } = sharedFacts;
    // `league/club` beside a file of another package's `club`. An extension no import names keeps its file out of the answer.
    const reads = (file: string) => resolveTarget("cloudvendor.docs.club", file, buildFilePathMap([{ filePath: `league/club${posix.extname(file)}` } as FileAnalysis])) === null;
    const odd: string[] = [];
    for (const [extension, language] of Object.entries(languageOfExtension)) {
      const own = !!factsFor(language)!.has.resolveImport && !factsFor(language)!.importsNameDeclarations;
      expect(ownImportRuleExtensions.has(extension), extension).toBe(own);
      for (const file of [`match${extension}`, `match${extension.toUpperCase()}`, `v1.0/match${extension}`]) if (reads(file) !== (own || !sourceExtension.test(file))) odd.push(file);
    }
    expect(odd).toEqual([]);
    expect([...ownImportRuleExtensions].filter((extension) => !languageOfExtension[extension])).toEqual([]);
    expect(["club.RB", "club.py", "v1.py/club.go", "club.go"].map(reads)).toEqual([true, true, false, false]);
    // A script known by its first line has no extension, so a dotted import of it may be a file of that name.
    const map = buildFilePathMap([{ filePath: "league/club.py" } as FileAnalysis]);
    expect(["bin/match", "v1.py/match", "match.py"].map((file) => resolveTarget("cloudvendor.docs.club", file, map))).toEqual(["league/club.py", "league/club.py", null]);
  });

  it("name what an import reaches outside the project", () => {
    for (const prefix of sharedFacts.externalModulePrefixes) expect(isExternalPackage(prefix), prefix).toBe(true);
    expect(sharedFacts.externalModulePrefixes).toEqual(every((f) => f.externalModulePrefixes));
    expect(isExternalPackage("kickoff")).toBe(false);
  });

  it("say which paths a file answers to", () => {
    const file = (language: Language, filePath: string, more: Partial<FileAnalysis> = {}) => ({ language, filePath, classes: [], functions: [], imports: [], exports: [], ...more }) as unknown as FileAnalysis;
    for (const f of facts) for (const extension of manifestFor(f.language)!.extensions) {
      const [plain, partial, platform] = [`league/club${extension}`, `league/_kit${extension}`, `league/bay.ios${extension}`];
      const map = buildFilePathMap([plain, partial, platform].map((path) => file(f.language, path)));
      // An extension with two dots loses what the pattern matches, as every path does.
      const base = (path: string) => path.replace(sharedFacts.sourceExtension, "");
      expect(map.get(base(plain)), plain).toBe(plain);
      expect(map.has("league/club"), plain).toBe(base(plain) === "league/club");
      expect(map.has(base(`league/kit${extension}`)), partial).toBe(f.partialPrefix === "_");
      expect(map.has("league/bay"), platform).toBe(base(platform) === "league/bay.ios" && (f.platformSuffixes?.includes(".ios") ?? false));
      // `league.Club` is the class a file of another name declares, where an import names the declared package.
      const declaring = file(f.language, `a/squad${extension}`, { packageName: "league", classes: [{ name: "Club" }] as FileAnalysis["classes"] });
      const user = `b/main${extension}`;
      expect(resolveTarget("league.Club", user, buildFilePathMap([declaring, file(f.language, user)])) === declaring.filePath, `${f.language} ${extension}`).toBe(!!f.importsDeclaredPackages);
    }
  });
});
