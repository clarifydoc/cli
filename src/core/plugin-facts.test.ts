import { describe, expect, it } from "vitest";
import type { Language } from "../types/analysis.js";
import { CALL_FACTS, LOADED_FACTS, MANIFEST_FACTS } from "../types/plugin-facts.js";
import { REGISTERED_LANGUAGES, manifestFor, pluginFor } from "../extractors/registry.js";
import { factsFor, loadedFactsFor, pluginFactsTable } from "./plugin-facts.js";

/** What `Plain` made of `original`, as the original again. */
function revived(plain: unknown, original: unknown): unknown {
  if (original instanceof RegExp) return new RegExp((plain as { source: string }).source, (plain as { flags: string }).flags);
  if (original instanceof Set) return new Set(plain as unknown[]);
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
    }
  });

  it("answer nothing for a language no plugin registers", () => {
    expect(factsFor("kickoff" as Language)).toBeUndefined();
    expect(loadedFactsFor("kickoff" as Language)).toBeUndefined();
    expect(pluginFactsTable(["kickoff" as Language]).loaded).toEqual({});
  });
});
