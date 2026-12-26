import { describe, expect, it, vi } from "vitest";

/** The test setup loads every plugin; here the modules are fresh, with only one language loaded. */
describe("the plugin facts before a plugin is loaded", () => {
  it("answer from the manifest, and refuse what only the plugin states", async () => {
    vi.resetModules();
    const { ensureLanguagesLoaded } = await import("../extractors/registry.js");
    const { factsFor, loadedFactsFor, pluginFactsTable } = await import("./plugin-facts.js");
    await ensureLanguagesLoaded(["go"]);
    expect(factsFor("ruby")).toBeDefined();
    expect(loadedFactsFor("go")).toBeDefined();
    // Asked for its manifest first: that record must not stand in for the plugin's.
    expect(() => loadedFactsFor("ruby")).toThrow(/not loaded/);
    expect(Object.keys(pluginFactsTable(["go"]).loaded)).toEqual(["go"]);
    await ensureLanguagesLoaded(["ruby"]);
    expect(loadedFactsFor("ruby")).toBeDefined();
    // What else the process loaded does not reach the table.
    expect(Object.keys(pluginFactsTable(["go"]).loaded)).toEqual(["go"]);
  });
});
