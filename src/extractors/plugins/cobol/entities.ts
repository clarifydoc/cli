import type { ClassInfo, FileAnalysis } from "../../../types/analysis.js";
import { byOrdinal } from "../../../core/ordinal.js";
import { EntityExtractor, type EntityExtractResult } from "../../entities/base.js";

/**
 * The tables a DCLGEN member declares are no entity of their own when a schema script states the same table: the
 * member is generated from that table, and the data model holds the table once, from the script that created it. A
 * table only a member declares stays (a program of a shop whose DDL lives elsewhere), and two members declaring one
 * table keep the first by path.
 */
export class CobolTableEntities extends EntityExtractor {
  readonly languages = ["cobol" as const];

  // The tables come from the file's `DECLARE … TABLE` classes (db2.ts), so a file states no entity here.
  extract(): EntityExtractResult {
    return { entities: [], relations: [] };
  }

  reconcileProject(analyses: FileAnalysis[]): void {
    const isTable = (c: ClassInfo): boolean => (c.decorators ?? []).includes("table");
    // The members first: a project with no COBOL table has nothing to reconcile (and no other file is read).
    const members = analyses.filter((a) => a.language === "cobol" && (a.classes ?? []).some(isTable));
    if (members.length === 0) return;
    // Per sub-project: a script of an unrelated project states nothing about this one's members.
    const scope = (a: FileAnalysis, name: string): string => `${a.projectId ?? "root"}\0${name}`;
    const qualified = new Set<string>();
    const bare = new Set<string>();
    for (const a of analyses) {
      if (a.language === "cobol") continue;
      for (const c of a.classes ?? []) {
        if (!isTable(c)) continue;
        const name = c.name.toLowerCase();
        qualified.add(scope(a, name));
        // A script that leaves the schema off (`CREATE TABLE club`) means the default schema: any schema's member is it.
        if (!name.includes(".")) bare.add(scope(a, name));
      }
    }
    // A `.dcl` member first (it is the DCLGEN output), then by path.
    const rank = (a: FileAnalysis): number => (/\.dcl$/i.test(a.filePath) ? 0 : 1);
    members.sort((x, y) => rank(x) - rank(y) || byOrdinal(x.filePath, y.filePath));
    const kept = new Set<string>();
    for (const a of members) {
      a.classes = a.classes.filter((c) => {
        if (!isTable(c)) return true;
        const name = c.name.toLowerCase();
        if (qualified.has(scope(a, name)) || bare.has(scope(a, name.split(".").pop()!))) return false;
        const key = scope(a, name);
        if (kept.has(key)) return false;
        kept.add(key);
        return true;
      });
    }
  }
}
