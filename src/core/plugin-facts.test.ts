import { describe, expect, it } from "vitest";
import type { Language } from "../types/analysis.js";
import type { LanguagePluginManifest } from "../types/language-plugin.js";
import { CALL_FACTS, CALL_HOOKS, LOADED_FACTS, LOADED_HOOKS, MANIFEST_FACTS, MANIFEST_HOOKS, MIXED_FACTS, NESTED_HOOKS } from "../types/plugin-facts.js";
import { REGISTERED_LANGUAGES, manifestFor, pluginFor } from "../extractors/registry.js";
import { factsFor, loadedFactsFor, manifestFor as manifestHooks, pluginFactsTable, pluginFor as pluginHooks, sharedFacts } from "./plugin-facts.js";

type Members = Record<string, unknown> | undefined;

/** The members holding functions too, of the plugin or the record `of`, with the names of their data. */
const mixed = (of: { valueOut?: object; structuralMatch?: object; calls?: { resultApplication?: object } }): [string, Members, readonly string[]][] => [
  ["valueOut", of.valueOut as Members, MIXED_FACTS.valueOut],
  ["structuralMatch", of.structuralMatch as Members, MIXED_FACTS.structuralMatch],
  ["resultApplication", of.calls?.resultApplication as Members, MIXED_FACTS.resultApplication],
];

/** What `Plain` made of `original`, as the original again. */
function revived(plain: unknown, original: unknown): unknown {
  if (original instanceof RegExp) return new RegExp((plain as { source: string }).source, (plain as { flags: string }).flags);
  if (original instanceof Set) return new Set(plain as unknown[]);
  if (original instanceof Map) return new Map([...original].map(([k, v]) => [k, revived((plain as Record<string, unknown>)[k], v)]));
  if (Array.isArray(original)) return original.map((v, i) => revived((plain as unknown[])[i], v));
  if (original && typeof original === "object") return Object.fromEntries(Object.entries(original).filter(([, v]) => v !== undefined).map(([k, v]) => [k, revived((plain as Record<string, unknown>)[k], v)]));
  return plain;
}

describe("the plugin facts of the linker", () => {
  it("hold what each manifest and each loaded plugin states", () => {
    for (const language of REGISTERED_LANGUAGES) {
      const [manifest, plugin] = [manifestFor(language)!, pluginFor(language)!];
      for (const name of MANIFEST_FACTS) {
        expect(factsFor(language)![name], `${language} ${name}`).toBe(manifest[name]);
        // One only the loaded plugin states belongs in LOADED_FACTS: `factsFor` would not know it.
        expect(plugin[name], `${language} ${name}`).toBe(manifest[name]);
      }
      for (const name of LOADED_FACTS) expect(loadedFactsFor(language)![name], `${language} ${name}`).toBe(plugin[name]);
      expect(!!loadedFactsFor(language)!.calls, language).toBe(!!plugin.calls);
      for (const name of CALL_FACTS) expect(loadedFactsFor(language)!.calls?.[name], `${language} calls.${name}`).toBe(plugin.calls?.[name]);
      const facts = mixed({ ...factsFor(language)!, ...loadedFactsFor(language)! });
      for (const [i, [name, stated, members]] of mixed(plugin).entries()) {
        const flags = name === "structuralMatch" ? ["namesTypes"] : [];
        expect(facts[i]![1] && Object.keys(facts[i]![1]!).sort(), `${language} ${name}`).toEqual(stated && [...members, ...flags].sort());
        for (const member of members) expect(facts[i]![1]?.[member], `${language} ${name}.${member}`).toBe(stated?.[member]);
      }
    }
  });

  it("flag each function a language has, in the records and in the table", () => {
    const table = JSON.parse(JSON.stringify(pluginFactsTable(REGISTERED_LANGUAGES))) as ReturnType<typeof pluginFactsTable>;
    /** The flags that a member of `of` stands behind, as both the record and the table have to write them. */
    const flags = (of: object | undefined, names: readonly string[]) => Object.fromEntries(names.filter((name) => (of as Members)?.[name]).map((name) => [name, true]));
    const found = new Set<string>();
    for (const language of REGISTERED_LANGUAGES) {
      const [manifest, plugin] = [manifestFor(language)!, pluginFor(language)!];
      const rows: [string, unknown, unknown, object][] = [
        ["has", factsFor(language)!.has, table.manifests[language]!.has, flags(manifest, MANIFEST_HOOKS)],
        ["hasLoaded", loadedFactsFor(language)!.hasLoaded, table.loaded[language]!.hasLoaded, flags(plugin, LOADED_HOOKS)],
        ["calls.has", loadedFactsFor(language)!.calls?.has ?? {}, table.loaded[language]!.calls?.has ?? {}, flags(plugin.calls, CALL_HOOKS)],
      ];
      for (const [name, record, written, expected] of rows) {
        expect(record, `${language} ${name}`).toEqual(expected);
        expect(written, `${language} ${name} of the table`).toStrictEqual(expected);
        for (const flag of Object.keys(expected)) found.add(flag);
      }
      // What only the loaded plugin has would be lost behind a flag of the manifest: it belongs in LOADED_HOOKS.
      for (const name of MANIFEST_HOOKS) expect(plugin[name], `${language} ${name}`).toBe(manifest[name]);
      expect(factsFor(language)!.structuralMatch?.namesTypes, language).toBe(manifest.structuralMatch?.typeNames && true);
      expect(!!factsFor(language)!.valueOut, language).toBe(!!manifest.valueOut);
      expect(!!loadedFactsFor(language)!.calls?.resultApplication, language).toBe(!!plugin.calls?.resultApplication);
      for (const [member, names] of Object.entries(NESTED_HOOKS)) {
        const holder = (plugin as unknown as Record<string, Members>)[member] ?? (plugin.calls as unknown as Record<string, Members>)?.[member];
        if (holder) expect(Object.keys(holder).filter((name) => typeof holder[name] === "function" && !(names as readonly string[]).includes(name)), `${language} ${member}`).toEqual([]);
      }
    }
    expect([...found].sort(), "a function no language has").toEqual([...new Set<string>([...MANIFEST_HOOKS, ...LOADED_HOOKS, ...CALL_HOOKS])].sort());
    // Stated by the loaded plugin alone, which is why its flag is no member of what `factsFor` gives.
    expect([manifestFor("swift")!.tupleElementsOf, loadedFactsFor("swift")!.hasLoaded.tupleElementsOf]).toEqual([undefined, true]);
  });

  it("tell two languages apart wherever their functions are two: the linker compares and keys by language", () => {
    const calling = REGISTERED_LANGUAGES.filter((language) => loadedFactsFor(language)!.calls);
    expect(calling.length).toBeGreaterThan(20);
    const reads: Array<(language: Language) => unknown> = [
      (language) => pluginFor(language)!.calls,
      (language) => pluginFor(language)!.calls!.overloadTypeKey,
      (language) => loadedFactsFor(language)!.calls!.resultApplication?.members,
    ];
    for (const read of reads) {
      const stated = calling.map(read).filter((value) => value !== undefined);
      expect(new Set(stated).size, String(read)).toBe(stated.length);
    }
  });

  it("survive JSON: no fact is a function, and each comes back as it was", () => {
    const table = JSON.parse(JSON.stringify(pluginFactsTable(REGISTERED_LANGUAGES))) as Record<"manifests" | "loaded", Record<string, Record<string, unknown>>>;
    const calls = (language: string) => table.loaded[language]!.calls as Record<string, unknown> | undefined;
    for (const language of REGISTERED_LANGUAGES) {
      const [manifest, plugin] = [manifestFor(language)!, pluginFor(language)!];
      for (const name of MANIFEST_FACTS) expect(revived(table.manifests[language]![name], manifest[name]), `${language} ${name}`).toEqual(manifest[name]);
      for (const name of CALL_FACTS) expect(revived(calls(language)?.[name], plugin.calls?.[name]), `${language} calls.${name}`).toEqual(plugin.calls?.[name]);
      for (const name of LOADED_FACTS) expect(revived(table.loaded[language]![name], plugin[name]), `${language} ${name}`).toEqual(plugin[name]);
      const facts = mixed({ ...table.manifests[language], ...table.loaded[language] });
      for (const [i, [name, stated, members]] of mixed(plugin).entries())
        for (const member of members) expect(facts[i]![1]?.[member], `${language} ${name}.${member}`).toEqual(stated?.[member]);
    }
  });

  it("gather what is one value for all languages", () => {
    const manifests = REGISTERED_LANGUAGES.map((language) => manifestFor(language)!);
    const { shared } = JSON.parse(JSON.stringify(pluginFactsTable([]))) as { shared: Record<string, unknown> };
    for (const [name, value] of Object.entries(sharedFacts)) expect(revived(shared[name], value), name).toEqual(value);
    expect(sharedFacts.builtinMembers).toEqual(new Set(manifests.flatMap((m) => m.builtinMembers ?? [])));
    for (const m of manifests) {
      for (const extension of m.extensions) expect(sharedFacts.languageOfExtension[extension.toLowerCase()], extension).toBe(m.language);
      if (m.family) expect(sharedFacts.extensionsOfFamily.get(m.family), m.language).toEqual(expect.arrayContaining(m.extensions.map((e) => e.toLowerCase())));
      for (const spec of m.packageManagers ?? []) if (spec.prefixMatch) expect(sharedFacts.packageSeparators.get(spec.ecosystem), spec.ecosystem).toBe(spec.prefixMatch.separator);
    }
  });

  it("answer nothing for a language no plugin registers", () => {
    expect(factsFor("kickoff" as Language)).toBeUndefined();
    expect(loadedFactsFor("kickoff" as Language)).toBeUndefined();
    expect(pluginFactsTable(["kickoff" as Language]).loaded).toEqual({});
  });

  it("are no member of what the table's own lookups give", () => {
    // The registry's lookups at run time, for a plugin's functions.
    expect(manifestHooks).toBe(manifestFor);
    expect(pluginHooks).toBe(pluginFor);
    // The compiler judges the rest (`npm run lint`): each marked line has to stay an error, however the plugin is handed on.
    const callsOf = (l: Language) => pluginHooks(l)?.calls;
    const pairsOf = (stated: { companionPairs?: boolean } | undefined) => stated?.companionPairs;
    const pairsOfWhole = (plugin: LanguagePluginManifest | undefined) => plugin?.companionPairs;
    const reads = (l: Language) => {
      // @ts-expect-error destructured
      const { importsBindNames } = manifestHooks(l) ?? {};
      // @ts-expect-error destructured in depth
      const { calls: { strictArity } = {} } = pluginHooks(l) ?? {};
      const { calls } = pluginHooks(l) ?? {};
      return [
        importsBindNames,
        strictArity,
        // @ts-expect-error a fact of the manifest
        manifestHooks(l)?.companionPairs,
        // @ts-expect-error by its text
        manifestHooks(l)?.["companionPairs"],
        // @ts-expect-error a fact of the loaded plugin
        pluginHooks(l)?.nestedTypePaths,
        // @ts-expect-error data no list names
        manifestHooks(l)?.predeclaredCalls,
        // @ts-expect-error a fact of the calls, through a variable
        calls?.noOverloads,
        // @ts-expect-error through a function
        callsOf(l)?.noOverloads,
        // @ts-expect-error the data beside a member's functions
        manifestHooks(l)?.valueOut?.index,
        // @ts-expect-error the same inside the calls
        callsOf(l)?.resultApplication?.members,
        // @ts-expect-error through a callback
        [l].map(manifestHooks).filter((m) => m?.companionPairs),
        // @ts-expect-error handed to a function that reads it
        pairsOf(manifestHooks(l)),
        // @ts-expect-error handed over as the whole plugin
        pairsOfWhole(manifestHooks(l)),
        manifestHooks(l)?.resolveImport,
        manifestHooks(l)?.valueOut?.takes,
        callsOf(l)?.overloadTypeKey,
      ];
    };
    expect(reads("kickoff" as Language).every((read) => read === undefined || Array.isArray(read))).toBe(true);
  });
});
