import { describe, it, expect } from "vitest";
import { namedQueries } from "../sql/named-queries.js";
import { scanLinks } from "../../../core/scan-testkit.js";

const SQL = `-- name: add-report-to-favorites!
INSERT INTO favorites (player_id, report_id)
VALUES (:player_id, :report_id);


-- name: get-report-by-slug^
SELECT id, slug FROM reports
WHERE slug = :slug;
`;

describe("named-query .sql files", () => {
  it("makes each `-- name:` block a function spanning its statement, the operator suffix dropped", () => {
    expect(namedQueries(SQL.split("\n")).map((f) => [f.name, f.line, f.endLine, f.markers![0]])).toEqual([
      ["add-report-to-favorites", 1, 3, '@named-query("add-report-to-favorites")'],
      ["get-report-by-slug", 6, 8, '@named-query("get-report-by-slug")'],
    ]);
  });

  it("reads HugSQL/PugSQL and sqlc headers", () => {
    expect(namedQueries(["-- :name find-player :? :1", "SELECT 1;", "-- name: GetScout :one", "SELECT 2;"]).map((f) => f.name)).toEqual(["find-player", "GetScout"]);
  });
});

describe("aiosql calls", () => {
  const repository = (loader: string, query: string) => `from ${loader} import queries

class ReportsRepository:
    async def get_report(self, slug):
        return await queries.${query}(self.connection, slug=slug)
`;
  const drawn = async (repo: string) =>
    (
      await scanLinks(
        {
          "league/store/sql/reports.sql": SQL,
          "league/store/queries.py": `import pathlib
import aiosql

queries = aiosql.from_path(pathlib.Path(__file__).parent / "sql", "asyncpg")
`,
          "league/other.py": `queries = connect()\n`,
          "archive/reports.sql": SQL,
          "league/reports.py": repo,
        },
        "dispatch:aiosql",
      )
    ).map((l) => `${l.sourceSymbol} → ${l.targetFile}::${l.targetSymbol}@${l.targetLine}`);

  it("links `queries.get_report_by_slug` to the block of that name under the loader's directory", async () => {
    expect(await drawn(repository("league.store.queries", "get_report_by_slug"))).toEqual([
      "ReportsRepository.get_report → league/store/sql/reports.sql::get-report-by-slug@6",
    ]);
  });

  it("links nothing for an object from a module that loads no queries, or a name no block has", async () => {
    expect(await drawn(repository("league.other", "get_report_by_slug"))).toEqual([]);
    expect(await drawn(repository("league.store.queries", "drop_everything"))).toEqual([]);
  });
});
