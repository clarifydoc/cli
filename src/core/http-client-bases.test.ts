import { describe, it, expect } from "vitest";
import { applyHttpClientBases } from "./http-client-bases.js";
import { buildImportIndex } from "./import-index.js";
import type { FileAnalysis } from "../types/analysis.js";

const file = (filePath: string, extra: Partial<FileAnalysis>): FileAnalysis =>
  ({ filePath, language: "typescript", projectId: "root", imports: [], exports: [], functions: [], classes: [], routes: [], dataSources: [], ...extra } as unknown as FileAnalysis);

describe("applyHttpClientBases", () => {
  it("prepends the base of a client created here or imported", () => {
    const client = file("src/services/apiClient.ts", { httpClientBases: { apiClient: "/api" } });
    const players = file("src/services/playerService.ts", {
      imports: [{ source: "./apiClient", specifiers: ["api"], isDefault: true, isNamespace: false, isType: false, line: 1 }],
    });
    const calls = [
      { kind: "api-call", name: "get", target: "/players", client: "api", calls: [], line: 3, filePath: "src/services/playerService.ts" },
      { kind: "api-call", name: "get", target: "/api/players", client: "api", calls: [], line: 4, filePath: "src/services/playerService.ts" },
      { kind: "api-call", name: "get", target: "https://x/players", client: "api", calls: [], line: 5, filePath: "src/services/playerService.ts" },
      { kind: "api-call", name: "get", target: "/players", client: "other", calls: [], line: 6, filePath: "src/services/playerService.ts" },
    ] as any[];
    const analyses = [client, players];
    expect(applyHttpClientBases(calls, analyses, buildImportIndex(analyses))).toBe(1);
    expect(calls.map((c) => c.target)).toEqual(["/api/players", "/api/players", "https://x/players", "/players"]);
  });

  const targetOf = (analyses: FileAnalysis[], filePath: string, client: string) => {
    const calls = [{ kind: "api-call", name: "get", target: "/clubs", client, calls: [], line: 3, filePath }] as any[];
    applyHttpClientBases(calls, analyses, buildImportIndex(analyses));
    return calls[0].target;
  };
  const cls = (name: string) => [{ name, methods: [], properties: [] }] as unknown as FileAnalysis["classes"];
  const service = file("lib/club_service.dart", { language: "dart", classes: cls("ClubService"), httpClientBases: { "ClubService._dio": "/api/v1", "ClubService.dio": "/api/v1" } });
  const screen = file("lib/club_screen.dart", { language: "dart" });

  it("finds a class's client in the one program file declaring the class, whatever a fake or another language names alike", () => {
    expect(targetOf([service, screen], "lib/club_screen.dart", "ClubService.dio")).toBe("/api/v1/clubs");
    const fake = file("test/club_test.dart", { language: "dart", classes: cls("ClubService") });
    const native = file("android/app/src/main/java/ClubService.java", { language: "java", classes: cls("ClubService") });
    expect(targetOf([service, screen, fake, native], "lib/club_screen.dart", "ClubService.dio")).toBe("/api/v1/clubs");
    const second = file("lib/old/club_service.dart", { language: "dart", classes: cls("ClubService") });
    expect(targetOf([service, screen, second], "lib/club_screen.dart", "ClubService.dio")).toBe("/clubs");
  });

  it("applies no base another file replaces, through whichever name the class gives the client", () => {
    const rebase = (written: string, filePath = "lib/main.dart", projectId = "root") => file(filePath, { language: "dart", projectId, httpClientRebases: [written] });
    for (const written of ["ClubService.dio", ".dio"]) {
      expect(targetOf([service, rebase(written)], "lib/club_service.dart", "ClubService._dio"), written).toBe("/clubs");
      expect(targetOf([service, screen, rebase(written)], "lib/club_screen.dart", "ClubService.dio"), written).toBe("/clubs");
    }
    // Another class's, a test's, and an unknown object of another sub-project's.
    for (const other of [rebase("CarService.dio"), rebase("ClubService.dio", "test/club_test.dart"), rebase(".dio", "other/lib/main.dart", "other")]) {
      expect(targetOf([service, other], "lib/club_service.dart", "ClubService._dio")).toBe("/api/v1/clubs");
    }
    // The app of a sub-project that has no such class of its own means this one.
    expect(targetOf([service, rebase("ClubService.dio", "app/lib/main.dart", "app")], "lib/club_service.dart", "ClubService._dio")).toBe("/clubs");
  });
});
