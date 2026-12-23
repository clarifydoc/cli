import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { buildSymbolLinks } from "../core/symbol-linker.js";
import { enhanceWithLsp, type DefinitionClient, type DefinitionSource } from "./lsp-enhancer.js";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";

/**
 * Phase C: where dependency injection would not choose among an interface's
 * implementations, the language server is asked where the member is
 * implemented, and the answer kept as ground truth — not as a link.
 */
const method = (name: string, line: number, calls: unknown[] = []) => ({ name, line, endLine: line + 3, params: [], calls, returnType: null, isAsync: false, isExported: true, decorators: [] });
const cls = (name: string, kind: "class" | "interface", methods: unknown[], extra: Record<string, unknown> = {}) =>
  ({ name, kind, extends: null, implements: [], methods, properties: [], decorators: [], isExported: true, line: 1, endLine: 30, ...extra });
const file = (filePath: string, classes: unknown[]) =>
  ({ filePath, projectId: "root", language: "csharp", functions: [], classes, imports: [], exports: [], routes: [], dataSources: [] }) as unknown as FileAnalysis;

describe("LSP implementations at DI refusals", () => {
  it("asks for each of two overloads on one line at its own call", async () => {
    const root = await mkdtemp(join(tmpdir(), "clarifydoc-impl-line-"));
    try {
      const line = "        _notifier.Send(car); _notifier.Send(garage);";
      await writeFile(join(root, "CarService.cs"), `${"\n".repeat(9)}${line}\n`);
      const columns = [line.indexOf("_notifier"), line.lastIndexOf("_notifier")];
      const calls = columns.map((column) => ({ name: "_notifier.Send", kind: "internal", target: null, line: 10, column }));
      const analyses = [file("INotifier.cs", [cls("INotifier", "interface", [method("Send", 3), method("Send", 4)])]), file("CarService.cs", [cls("CarService", "class", [method("Place", 5, calls)])])];
      const links = columns.map((column, i) => ({
        sourceFile: "CarService.cs", sourceSymbol: "CarService.Place", sourceLine: 10, callName: "_notifier.Send", targetFile: "INotifier.cs", targetSymbol: "INotifier.Send", targetLine: 3 + i,
        overload: true, callColumns: [column], confidence: "INFERRED", strategy: "injection", relation: "calls",
      })) as unknown as SymbolLink[];
      const asked: number[] = [];
      const client: DefinitionClient = {
        getDefinition: async () => [], getReferences: async () => [], supportsReferences: false, supportsImplementation: true,
        getImplementation: async (_f, _line, col) => (asked.push(col), []),
      };
      const source: DefinitionSource = { kind: "fake", initialize: async () => ["fake-csharp"], clientFor: () => client, shutdown: async () => {} };
      await enhanceWithLsp({ projectRoot: root, analyses, existingLinks: links, files: [], verbose: false, source });
      expect(asked).toEqual([line.indexOf("Send"), line.lastIndexOf("Send")]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "clarifydoc-impl-"));
    await mkdir(join(dir, "App"), { recursive: true });
    await writeFile(join(dir, "App", "CarService.cs"), `${"\n".repeat(9)}        _notifier.Send(car);\n`);
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("asks where the interface member the call stayed on is implemented, and records the answer without linking it", async () => {
    const analyses = [
      file("Domain/INotifier.cs", [cls("INotifier", "interface", [method("Send", 3)])]),
      file("Infra/MailNotifier.cs", [cls("MailNotifier", "class", [method("Send", 7)], { implements: ["INotifier"] })]),
      file("Infra/SmsNotifier.cs", [cls("SmsNotifier", "class", [method("Send", 9)], { implements: ["INotifier"] })]),
      file("App/CarService.cs", [cls("CarService", "class", [method("Place", 5, [{ name: "_notifier.Send", kind: "internal", target: null, line: 10 }])], {
        properties: [{ name: "_notifier", type: "INotifier", visibility: "private", isStatic: false, isReadonly: true }],
      })]),
    ];
    const links = buildSymbolLinks(analyses);
    expect(links.find((l) => l.sourceFile === "App/CarService.cs" && l.relation !== "reference")).toMatchObject({ targetSymbol: "INotifier.Send", strategy: "injection" });

    const asked: Array<[string, number, number]> = [];
    const client: DefinitionClient = {
      getDefinition: async () => [],
      getReferences: async () => [],
      supportsReferences: false,
      supportsImplementation: true,
      getImplementation: async (f, line, col) => {
        asked.push([f, line, col]);
        return [{ uri: "Infra/MailNotifier.cs", line: 6, character: 4 }, { uri: "Infra/SmsNotifier.cs", line: 8, character: 4 }];
      },
    };
    const source: DefinitionSource = { kind: "fake", initialize: async () => ["fake-csharp"], clientFor: () => client, shutdown: async () => {} };
    const r = await enhanceWithLsp({ projectRoot: dir, analyses, existingLinks: links, files: [], verbose: false, source });
    // At the method's own token, 0-based line.
    expect(asked).toEqual([["App/CarService.cs", 9, 18]]);
    expect(r.implementationRecords).toEqual([{
      sourceFile: "App/CarService.cs", sourceSymbol: "CarService.Place", line: 10, column: 18, callName: "_notifier.Send",
      language: "csharp", interfaceSymbol: "INotifier.Send",
      implementations: [{ file: "Infra/MailNotifier.cs", line: 7 }, { file: "Infra/SmsNotifier.cs", line: 9 }],
    }]);
    // Recorded, not applied: the call still stays on the interface.
    expect(r.enhancedLinks.filter((l) => l.sourceFile === "App/CarService.cs" && l.relation !== "reference").map((l) => l.targetSymbol)).toEqual(["INotifier.Send"]);
  });
});
