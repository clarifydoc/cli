import { afterAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { analyze } from "../../../core/analyzer.js";
import { pluginFor } from "../../registry.js";

const messages =
  "<context><name>Garage</name><message><source>Open bay (%1)</source>" +
  "<translation>Tor öffnen (%1) für Wagen (rot)</translation></message></context>\n</TS>\n";

const REFUSED: Record<string, string> = {
  "with an XML declaration": `<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE TS>\n<TS version="2.1" language="de_DE">\n${messages}`,
  "on one line after a byte-order mark": `\uFEFF<?xml version="1.0" ?><!DOCTYPE TS><TS version="2.1" language="fr">${messages}`,
  "with the document type first": `<!DOCTYPE TS><TS>\n${messages}`,
  "with neither, after blank lines": `\r\n\n<TS version="2.1" language="it">\n${messages}`,
  "with its attributes on lines of their own": `<TS\n    version="2.1"\n    language="es">\n${messages}`,
  "with its language first": `<TS language="pt" version="2.1">\n${messages}`,
  "that is some other XML": '<?xml version="1.0"?>\n<club><name>Rovers (home)</name></club>\n',
};

const READ: Record<string, string> = {
  "a type assertion": "<any>globalThis;\nexport function parkCar(name: string) { return name; }\n",
  "a generic arrow": "<T>(value: T) => value;\nexport function washCar(name: string) { return name; }\n",
  "an assertion to a type named TS": "<TS>value;\nexport function towCar(name: string) { return name; }\n",
  "type parameters named TS and version": "<TS, version = TS>(value: TS, other: version) => value;\n",
  "a constraint with a version": '<TS extends { version: "2.1" }>(value: TS) => value.version;\n',
  "an assertion to a conditional type": '<TS extends "2.1" ? string : number>value;\nexport function lendCar(name: string) { return name; }\n',
  "a comment that quotes the header": '// <?xml version="1.0"?><!DOCTYPE TS><TS version="2.1">\nexport const bay = 1;\n',
  "a string that holds the header": 'export const header = `<?xml version="1.0" ?><!DOCTYPE TS><TS version="2.1">`;\n',
  "no text at all": "",
};

describe("XML translation files that share TypeScript's extension", () => {
  const read = (text: string, path: string) => pluginFor("typescript")!.preprocess!(text, path);
  const refusal = { skip: expect.stringContaining("XML") };

  it.each(Object.entries(REFUSED))("refuses a file %s", (_shape, text) => {
    expect(read(text, "i18n/garage_de.ts")).toEqual(refusal);
    expect(read(text, "i18n/GARAGE_DE.TS")).toEqual(refusal);
  });

  it.each(Object.entries(READ))("reads a file that opens with %s as written", (_shape, text) => {
    expect(read(text, "src/garage.ts")).toBeNull();
  });

  it("leaves the other files of the TypeScript plugin alone", () => {
    // An element at the start of a `.tsx` file is code; a Vue component keeps its script.
    expect(read('<TS version="2.1">bay</TS>;\n', "src/Bay.tsx")).toBeNull();
    const component = '<?xml version="1.0"?>\n<template><p>bay</p></template>\n<script lang="ts">\nexport const bay = 1;\n</script>\n';
    expect(read(component, "src/Bay.vue")).toHaveProperty("sourceText");
  });

  describe("in a whole analysis", () => {
    const root = mkdtempSync(join(tmpdir(), "clarifydoc-ts-xml-src-"));
    const out = mkdtempSync(join(tmpdir(), "clarifydoc-ts-xml-out-"));
    afterAll(() => {
      for (const dir of [root, out]) rmSync(dir, { recursive: true, force: true });
    });

    it("gives a translation file no analysis and no parse error", async () => {
      mkdirSync(join(root, "src"));
      mkdirSync(join(root, "i18n"));
      writeFileSync(join(root, "src/garage.ts"), "export function openBay(bay: number) { return closeBay(bay); }\nexport function closeBay(bay: number) { return bay; }\n");
      Object.values(REFUSED).forEach((text, i) => writeFileSync(join(root, `i18n/garage_${i}.ts`), text));
      const result = await analyze({ projectRoot: root, outputDir: out, lsp: false, gitHistory: false, incremental: true, stableOutput: true });
      expect(result.files).toEqual(["src/garage.ts"]);
      expect(existsSync(join(out, "src/garage.ts.json"))).toBe(true);
      expect(existsSync(join(out, "i18n"))).toBe(false);
      const written = <T>(name: string) => JSON.parse(readFileSync(join(out, name), "utf-8")) as T;
      const summary = written<{ coverage: { parseErrors: { files: number } } }>("project-summary.json");
      expect(summary.coverage.parseErrors.files).toBe(0);
      const manifest = written<{ entries: object; skipped: object }>("manifest.json");
      expect(Object.keys(manifest.entries)).toEqual(["src/garage.ts"]);
      expect(Object.keys(manifest.skipped)).toHaveLength(Object.keys(REFUSED).length);
    });
  });
});
