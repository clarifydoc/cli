import type { FileAnalysis } from "../../../types/analysis.js";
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
    const qualified = new Set<string>();
    const bare = new Set<string>();
    for (const a of analyses) {
      if (a.language === "cobol") continue;
      for (const c of a.classes ?? []) {
        if (!(c.decorators ?? []).includes("table")) continue;
        const name = c.name.toLowerCase();
        qualified.add(name);
        // A script that leaves the schema off (`CREATE TABLE club`) means the default schema: any schema's member is it.
        if (!name.includes(".")) bare.add(name);
      }
    }
    const members = analyses.filter((a) => a.language === "cobol" && (a.classes ?? []).some((c) => (c.decorators ?? []).includes("table")));
    members.sort((x, y) => (x.filePath < y.filePath ? -1 : x.filePath > y.filePath ? 1 : 0));
    const kept = new Set<string>();
    for (const a of members) {
      a.classes = a.classes.filter((c) => {
        if (!(c.decorators ?? []).includes("table")) return true;
        const name = c.name.toLowerCase();
        if (qualified.has(name) || bare.has(name.split(".").pop()!)) return false;
        if (kept.has(name)) return false;
        kept.add(name);
        return true;
      });
    }
  }
}
