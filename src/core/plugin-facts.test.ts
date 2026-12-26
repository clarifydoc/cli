import { describe, expect, it } from "vitest";
import type { Language } from "../types/analysis.js";
import { CALL_FACTS, LOADED_FACTS, MANIFEST_FACTS, MIXED_FACTS } from "../types/plugin-facts.js";
import { REGISTERED_LANGUAGES, manifestFor, pluginFor } from "../extractors/registry.js";
import { factsFor, loadedFactsFor, pluginFactsTable, sharedFacts } from "./plugin-facts.js";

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
        // A manifest fact only the plugin states belongs in LOADED_FACTS: `factsFor` would not know it.
        expect(loadedFactsFor(language)![name], `${language} ${name}`).toBe(manifest[name]);
      }
      for (const name of LOADED_FACTS) expect(loadedFactsFor(language)![name], `${language} ${name}`).toBe(plugin[name]);
      expect(!!loadedFactsFor(language)!.calls, language).toBe(!!plugin.calls);
      for (const name of CALL_FACTS) expect(loadedFactsFor(language)!.calls?.[name], `${language} calls.${name}`).toBe(plugin.calls?.[name]);
      const facts = mixed(loadedFactsFor(language)!);
      for (const [i, [name, stated, members]] of mixed(plugin).entries()) {
        expect(facts[i]![1] && Object.keys(facts[i]![1]!).sort(), `${language} ${name}`).toEqual(stated && [...members].sort());
        for (const member of members) expect(facts[i]![1]?.[member], `${language} ${name}.${member}`).toBe(stated?.[member]);
      }
      expect(factsFor(language)!.valueOut, language).toEqual(loadedFactsFor(language)!.valueOut);
      expect(factsFor(language)!.structuralMatch, language).toEqual(loadedFactsFor(language)!.structuralMatch);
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
});
