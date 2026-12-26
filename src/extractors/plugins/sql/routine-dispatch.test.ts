import { describe, it, expect } from "vitest";
import { scanLinks } from "../../../core/scan-testkit.js";

const links = async (files: Record<string, string>): Promise<string[]> =>
  (await scanLinks(files, "dispatch:sql-routine")).map((l) => `${l.sourceFile}::${l.sourceSymbol}:${l.sourceLine} -> ${l.targetFile}::${l.targetSymbol} ${l.confidence}`);

const PROCEDURES = `CREATE PROCEDURE dbo.usp_SignPlayer @PlayerId INT
AS
BEGIN
  INSERT INTO Signings (PlayerId) VALUES (@PlayerId);
  EXEC dbo.usp_NotifyAgent @PlayerId;
END
GO
CREATE PROCEDURE dbo.usp_NotifyAgent @PlayerId INT
AS
BEGIN
  INSERT INTO AgentNotices (PlayerId) VALUES (@PlayerId);
END
GO
`;

const CONTROLLER = `using System.Data;
using Dapper;

public class PlayersController
{
    private readonly IDbConnection connection;

    public void Sign()
    {
        using var cmd = new SqlCommand("dbo.usp_SignPlayer", conn);
        cmd.CommandType = CommandType.StoredProcedure;
        cmd.ExecuteNonQuery();
    }

    public async Task Agent()
    {
        await connection.ExecuteAsync("EXEC usp_NotifyAgent @PlayerId", new { PlayerId = 7 });
    }
}
`;

describe("a stored routine called by name reaches the routine a script declares", () => {
  it("links the method holding the call, by the name as written or by its bare name", async () => {
    expect(await links({ "db/procs.sql": PROCEDURES, "Api/PlayersController.cs": CONTROLLER })).toEqual([
      "Api/PlayersController.cs::PlayersController.Sign:12 -> db/procs.sql::dbo.usp_SignPlayer EXTRACTED",
      "Api/PlayersController.cs::PlayersController.Agent:17 -> db/procs.sql::dbo.usp_NotifyAgent INFERRED",
      "db/procs.sql::dbo.usp_SignPlayer:5 -> db/procs.sql::dbo.usp_NotifyAgent EXTRACTED",
    ]);
  });

  it("decides nothing between two routines of one bare name, unless exactly one is the caller's sub-project's", async () => {
    const notify = (schema: string): string => `CREATE PROCEDURE ${schema}.usp_NotifyAgent @PlayerId INT\nAS\nBEGIN\n  SELECT PlayerId FROM AgentNotices;\nEND\nGO\n`;
    const project = `<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="Dapper" Version="2.1.0" /></ItemGroup></Project>\n`;
    expect(await links({
      "Api/Api.csproj": project,
      "Api/PlayersController.cs": CONTROLLER,
      "Api/procs.sql": PROCEDURES,
      "Reports/Reports.csproj": project,
      "Reports/procs.sql": notify("reports"),
      "Reports/NightlyReport.cs": CONTROLLER.replace("PlayersController", "NightlyReport"),
      "Scouting/Scouting.csproj": project,
      "Scouting/home.sql": notify("home"),
      "Scouting/away.sql": notify("away"),
      "Scouting/Scout.cs": CONTROLLER.replace("PlayersController", "Scout"),
      "Tools/Tools.csproj": project,
      "Tools/Resend.cs": CONTROLLER.replace("PlayersController", "Resend"),
    })).toEqual([
      "Api/PlayersController.cs::PlayersController.Sign:12 -> Api/procs.sql::dbo.usp_SignPlayer EXTRACTED",
      "Api/PlayersController.cs::PlayersController.Agent:17 -> Api/procs.sql::dbo.usp_NotifyAgent INFERRED",
      "Api/procs.sql::dbo.usp_SignPlayer:5 -> Api/procs.sql::dbo.usp_NotifyAgent EXTRACTED",
      "Reports/NightlyReport.cs::NightlyReport.Sign:12 -> Api/procs.sql::dbo.usp_SignPlayer EXTRACTED",
      "Reports/NightlyReport.cs::NightlyReport.Agent:17 -> Reports/procs.sql::reports.usp_NotifyAgent INFERRED",
      "Scouting/Scout.cs::Scout.Sign:12 -> Api/procs.sql::dbo.usp_SignPlayer EXTRACTED",
      "Tools/Resend.cs::Resend.Sign:12 -> Api/procs.sql::dbo.usp_SignPlayer EXTRACTED",
    ]);
  });
});

describe("a package's subprograms are reached as package.routine", () => {
  const packageBody = (name: string): string => `CREATE OR REPLACE PACKAGE BODY ${name} AS
  PROCEDURE bill_club(p_club_id IN NUMBER) IS
  BEGIN
    INSERT INTO invoices (club_id) VALUES (p_club_id);
  END bill_club;
END ${name};
/
`;

  it("links a client's call and a SQL routine's whatever the case, never by the bare routine name", async () => {
    expect(await links({
      "db/fee_pkg.pkb": packageBody("fee_pkg"),
      "db/other_pkg.pkb": packageBody("other_pkg"),
      "db/season.sql": "CREATE OR REPLACE PROCEDURE close_season(p_club_id IN NUMBER) IS\nBEGIN\n  FEE_PKG.Bill_Club(p_club_id);\nEND close_season;\n/\n",
      "Api/Billing.cs": `using System.Data;
using Dapper;

public class Billing
{
    private readonly IDbConnection connection;

    public async Task Run()
    {
        await connection.ExecuteAsync("FEE_PKG.BILL_CLUB", new { p = 1 }, commandType: CommandType.StoredProcedure);
    }

    public async Task Bare()
    {
        await connection.ExecuteAsync("bill_club", new { p = 1 }, commandType: CommandType.StoredProcedure);
    }
}
`,
    })).toEqual([
      "Api/Billing.cs::Billing.Run:10 -> db/fee_pkg.pkb::fee_pkg.bill_club EXTRACTED",
      "db/season.sql::close_season:3 -> db/fee_pkg.pkb::fee_pkg.bill_club EXTRACTED",
    ]);
  });
});
