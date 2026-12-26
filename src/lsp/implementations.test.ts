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

  it("sends a definition on one of two interfaces told apart by their type parameters to that one's implementation", async () => {
    const root = await mkdtemp(join(tmpdir(), "clarifydoc-impl-count-"));
    try {
      const calls = ["_plain.Wipe", "_typed.Wipe"].map((name, i) => ({ name, kind: "internal", target: null, line: 10 + i }));
      await writeFile(join(root, "Keeper.cs"), `${"\n".repeat(9)}        _plain.Wipe();\n        _typed.Wipe();\n`);
      const analyses = [
        file("IStore.cs", [cls("IStore", "interface", [method("Wipe", 3)], { typeParameters: ["T"], line: 2, endLine: 4 }), cls("IStore", "interface", [method("Wipe", 8)], { line: 7, endLine: 9 })]),
        file("MatchStore.cs", [cls("MatchStore", "class", [method("Wipe", 4)], { implements: ["IStore<Match>"] })]),
        file("PlainStore.cs", [cls("PlainStore", "class", [method("Wipe", 6)], { implements: ["IStore"] })]),
        file("Keeper.cs", [cls("Keeper", "class", [method("Go", 8, calls)], { properties: [
          { name: "_plain", type: "IStore", visibility: "private", isStatic: false, isReadonly: true }, { name: "_typed", type: "IStore<Match>", visibility: "private", isStatic: false, isReadonly: true },
        ] })]),
      ];
      const answered = async (line: (asked: number) => { uri: string; line: number }): Promise<string[]> => {
        const client: DefinitionClient = {
          getDefinition: async (_f, asked) => [{ ...line(asked), character: 4 }], getReferences: async () => [], supportsReferences: false, supportsImplementation: false, getImplementation: async () => [],
        };
        const source: DefinitionSource = { kind: "fake", initialize: async () => ["fake-csharp"], clientFor: () => client, shutdown: async () => {} };
        const r = await enhanceWithLsp({ projectRoot: root, analyses, existingLinks: [], files: [], verbose: false, source });
        return r.enhancedLinks.filter((l) => l.sourceFile === "Keeper.cs").map((l) => `${l.callName} → ${l.targetSymbol}`).sort();
      };
      // The definition stands on the interface member, or on the field for the plain one.
      const onMember = await answered((asked) => ({ uri: "IStore.cs", line: asked === 9 ? 7 : 2 }));
      expect(onMember).toEqual(["_plain.Wipe → PlainStore.Wipe", "_typed.Wipe → MatchStore.Wipe"]);
      const onField = await answered((asked) => (asked === 9 ? { uri: "Keeper.cs", line: 1 } : { uri: "IStore.cs", line: 2 }));
      expect(onField[0]).toBe("_plain.Wipe → PlainStore.Wipe");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("takes the class whose supertype a package may declare as the one implementation, and leaves a field of two on its interface", async () => {
    const root = await mkdtemp(join(tmpdir(), "clarifydoc-impl-package-"));
    try {
      await writeFile(join(root, "match.ts"), `${"\n".repeat(9)}  this.scorer.score(2);\n  this.referee.whistle();\n`);
      const calls = ["scorer.score", "referee.whistle"].map((name, i) => ({ name: `this.${name}`, kind: "internal", target: null, line: 10 + i }));
      const typed = (filePath: string, classes: unknown[], imports: unknown[] = []): FileAnalysis => ({ ...file(filePath, classes), language: "typescript", imports }) as unknown as FileAnalysis;
      const analyses = [
        typed("scorer.ts", [cls("Scorer", "interface", [method("score", 2)]), cls("Referee", "interface", [method("whistle", 8)])]),
        // `turf.Scorer` of the package `stadium-turf`: the step knows no declared packages and reads the project's `Scorer`.
        typed("home.ts", [cls("Home", "class", [method("score", 3)], { implements: ["turf.Scorer"] })], [{ source: "stadium-turf", specifiers: ["turf"], isDefault: false, isNamespace: true, isType: false, line: 1 }]),
        typed("referees.ts", [cls("Main", "class", [method("whistle", 4)], { implements: ["Referee"] }), cls("Fourth", "class", [method("whistle", 9)], { implements: ["Referee"] })], [{ source: "./scorer", specifiers: ["Referee"], isDefault: false, isNamespace: false, isType: true, line: 1 }]),
        typed("match.ts", [cls("Match", "class", [method("play", 8, calls)], { properties: [
          { name: "scorer", type: "Scorer", visibility: "private", isStatic: false, isReadonly: true }, { name: "referee", type: "Referee", visibility: "private", isStatic: false, isReadonly: true },
        ] })], [{ source: "./scorer", specifiers: ["Scorer", "Referee"], isDefault: false, isNamespace: false, isType: true, line: 1 }]),
      ];
      const client: DefinitionClient = {
        // On the interface's member, then on the field.
        getDefinition: async (_f, asked) => [asked === 9 ? { uri: "scorer.ts", line: 1, character: 4 } : { uri: "match.ts", line: 1, character: 4 }], getReferences: async () => [], supportsReferences: false, supportsImplementation: false, getImplementation: async () => [],
      };
      const source: DefinitionSource = { kind: "fake", initialize: async () => ["fake-typescript"], clientFor: () => client, shutdown: async () => {} };
      const r = await enhanceWithLsp({ projectRoot: root, analyses, existingLinks: [], files: [], verbose: false, source });
      expect(r.enhancedLinks.filter((l) => l.sourceFile === "match.ts").map((l) => `${l.callName} → ${l.targetFile} ${l.targetSymbol} ${l.targetLine}`).sort()).toEqual([
        "this.referee.whistle → scorer.ts Referee.whistle 8", "this.scorer.score → home.ts Home.score 3",
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
