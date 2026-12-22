import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/**
 * A class announced by a forward declaration (`TClub = class;`) has two rows of one name in its unit. A property read, a
 * parameterless method written without parentheses and a bare `inherited` reach the row that declares the method. (real-repo gap)
 */
const FILES: Record<string, string> = {
  "Source/Clubs.pas": `unit Clubs;

interface

type
  TClub = class;

  TPlayer = class
  private
    FClub: TClub;
  public
    function Badge: string;
  end;

  TClub = class
  private
    FPoints: Integer;
    function GetPoints: Integer;
  public
    function Nickname: string;
    procedure Report; virtual;
    property Points: Integer read GetPoints;
    property Rank: Integer read FPoints;
  end;

  TSheet = class;

  TDesk = class
  private
    FSheet: TSheet;
  public
    function Shown: string;
    function Changed: Boolean;
    procedure Added;
  end;

  TSheet = class
  private
    function GetLineup: string; overload;
    function GetLineup(Home, Away: Boolean): string; overload;
    procedure AddRow(const A, B: Integer);
    procedure Refresh;
  public
    function Booked(Seat: Integer): Boolean; overload;
    function Booked: Boolean; overload;
    function Add(Player: TPlayer): Integer; overload;
    function Add(Name: string = ''): Integer; overload;
    procedure Fill(Count: Integer);
    property Report: string read GetLineup;
  end;

  TYouthClub = class(TClub)
  public
    procedure Report; override;
  end;

implementation

function TPlayer.Badge: string;
begin
  if (FClub.Points > 3) and (FClub.Rank > 1) then
    Result := FClub.Nickname;
end;

function TClub.GetPoints: Integer;
begin
  Result := FPoints;
end;

function TClub.Nickname: string;
begin
  Result := 'Rovers';
end;

procedure TClub.Report;
begin
  FPoints := 0;
end;

function TDesk.Shown: string;
begin
  Result := FSheet.Report;
end;

function TDesk.Changed: Boolean;
begin
  Result := FSheet.Booked;
end;

procedure TDesk.Added;
var
  Row: Integer;
begin
  Row := FSheet.Add;
end;

function TSheet.GetLineup: string;
begin
  Refresh;
  Result := 'short';
end;

function TSheet.GetLineup(Home, Away: Boolean): string;
begin
  Result := GetLineup;
end;

procedure TSheet.AddRow(const A, B: Integer);
begin
end;

procedure TSheet.Refresh;
begin
end;

function TSheet.Booked(Seat: Integer): Boolean;
begin
  Result := Column > 0;
end;

function TSheet.Booked: Boolean;
begin
  Result := Booked(1);
end;

function TSheet.Add(Player: TPlayer): Integer;
begin
  Result := 1;
end;

function TSheet.Add(Name: string): Integer;
begin
  Result := 2;
end;

procedure TSheet.Fill(Count: Integer);
var
  Rows: Integer;

  function AddRow: Integer;
  begin
    Result := 1;
  end;

  procedure Twice;
  begin
    AddRow;
    Refresh;
  end;

begin
  Rows := AddRow;
  Twice;
end;

procedure TYouthClub.Report;
begin
  inherited;
end;

end.
`,
};

describe("a Pascal class with a forward declaration", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  it("reads a property through its getter, never one backed by a field", () => {
    const from = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol === caller).map((l) => `${l.callName} -> ${l.targetSymbol}`).sort();
    expect(from("TPlayer.Badge")).toEqual(["FClub.Nickname -> TClub.Nickname", "FClub.Points -> TClub.GetPoints"]);
    expect(from("TYouthClub.Report")).toEqual(["super -> TClub.Report"]);
  });

  const rows = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol.replace(/\(.*/, "") === caller)
    .map((l) => `${l.callName} ${l.relation} ${FILES["Source/Clubs.pas"]!.split("\n")[l.targetLine - 1]}`);

  it("runs the overload that takes nothing, wherever the class declares it", () => {
    expect(rows("TDesk.Shown")).toEqual(["FSheet.Report calls function TSheet.GetLineup: string;"]);
    expect(rows("TDesk.Changed")).toEqual(["FSheet.Booked calls function TSheet.Booked: Boolean;"]);
    expect(rows("TDesk.Added")).toEqual(["FSheet.Add calls function TSheet.Add(Name: string): Integer;"]);
  });

  it("keeps each overload's own body: its lines and its calls", () => {
    expect(rows("TSheet.GetLineup").sort()).toEqual(["GetLineup calls function TSheet.GetLineup: string;", "Refresh calls procedure TSheet.Refresh;"]);
  });

  it("calls a routine nested in the method, never the class's method of its name", () => {
    expect(rows("TSheet.Fill")).toEqual(["Refresh calls procedure TSheet.Refresh;"]);
  });
});
