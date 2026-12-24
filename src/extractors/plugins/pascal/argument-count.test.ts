import { readFile } from "fs/promises";
import { join } from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FileAnalysis } from "../../../types/analysis.js";
import { scanFiles, type Scan } from "../../../core/scan-testkit.js";

/** A call reaches the overload that takes as many arguments as it passes, whatever the order the class writes them in. (real-repo gap) */
const FILES: Record<string, string> = {
  "Source/Garages.pas": `unit Garages;

interface

type
  TWideBay = class;

  TBay = class
  public
    constructor Create; overload;
    constructor Create(Owner: TObject); overload;
    constructor CreateFrom(Other: TBay; Deep: Boolean = False);
    procedure Wash; overload;
    procedure Wash(Hard: Boolean); overload;
    procedure Paint(const Colors: array of Integer; Coats: Integer = 1); overload;
    procedure Paint(const Name: string; Coats, Hours: Integer); overload;
    procedure Tune(A: Integer{$IFDEF TURBO}; B: Integer{$ENDIF});
    procedure Fix(A, B: Integer); overload; virtual;
    procedure Fix(A: Integer); overload;
    procedure Fix; overload;
    function Row(A: Integer): Integer; overload;
    function Row(A, B: Integer): Integer; overload;
    property Rows[A: Integer]: Integer read Row;
  end;

  TWideBay = class(TBay)
  public
    constructor Create(Owner: TObject; Wide: Boolean); overload;
    procedure Fix(A, B: Integer); override;
    procedure Polish;
    procedure Wash(Hard, Long: Boolean); overload;
  end;

  ShopBay = class(TBay)
  public
    constructor Create(Owner: TObject; Shop: Integer);
  end;

function Title(const Club: string; const Caption: string = ''): string; overload;
function Title(A, B, C: Integer): string; overload;
procedure Announce(const Text: string; Loud: Boolean = True);
procedure Kick(Power: Integer);

implementation

constructor TBay.Create;
begin
end;

constructor TBay.Create(Owner: TObject);
begin
end;

constructor TBay.CreateFrom(Other: TBay; Deep: Boolean);
begin
end;

procedure TBay.Wash;
begin
end;

procedure TBay.Wash(Hard: Boolean);
begin
end;

procedure TBay.Paint(const Colors: array of Integer; Coats: Integer);
begin
end;

procedure TBay.Paint(const Name: string; Coats, Hours: Integer);
begin
end;

procedure TBay.Tune(A: Integer{$IFDEF TURBO}; B: Integer{$ENDIF});
begin
end;

procedure TBay.Fix(A, B: Integer);
begin
end;

procedure TBay.Fix(A: Integer);
begin
end;

procedure TBay.Fix;
begin
end;

function TBay.Row(A: Integer): Integer;
begin
end;

function TBay.Row(A, B: Integer): Integer;
begin
end;

constructor TWideBay.Create(Owner: TObject; Wide: Boolean);
begin
  inherited Create(Owner);
end;

constructor ShopBay.Create(Owner: TObject; Shop: Integer);
begin
end;

procedure TWideBay.Fix;
begin
  inherited;
end;

procedure TWideBay.Polish;
begin
  inherited Fix(1);
  inherited Wash;
end;

procedure TWideBay.Wash(Hard, Long: Boolean);
begin
end;

function Title(const Club: string; const Caption: string): string;
begin
end;

function Title(A, B, C: Integer): string;
begin
end;

procedure Announce;
begin
end;

procedure Kick;
begin
end;

end.
`,
  "Source/Drivers.pas": `unit Drivers;

interface

uses Garages;

type
  TDriver = class
  private
    FBay: TBay;
    FWide: TWideBay;
  public
    procedure Hard;
    procedure Soft;
    procedure Empty;
    procedure Spelled;
    procedure Commented;
    procedure Chosen;
    procedure Lists;
    procedure Named;
    procedure Turbo;
    procedure TurboBoth;
    procedure Library;
    procedure Misfit;
    procedure Reach;
    procedure Titles;
    procedure Speak;
    procedure Shoot;
    procedure Read(Item: TObject);
    procedure Cast(Item: TObject);
    procedure BuildEmpty;
    procedure BuildOwned;
    procedure BuildFrom;
    procedure BuildWide;
    procedure Pick;
    procedure Omitted;
    procedure Indexed;
  end;

implementation

procedure TDriver.Hard;
begin
  FBay.Wash(True);
end;

procedure TDriver.Soft;
begin
  FBay.Wash;
end;

procedure TDriver.Empty;
begin
  FBay.Wash();
end;

procedure TDriver.Spelled;
begin
  FBAY.WASH;
end;

procedure TDriver.Commented;
begin
  FBay.Wash({ hard } True // yes
  );
end;

procedure TDriver.Chosen;
begin
  if FBay <> nil then FBay.Wash(True) else FBay.Wash;
end;

procedure TDriver.Lists;
begin
  FBay.Paint([1, 2, 3]);
end;

procedure TDriver.Named;
begin
  FBay.Paint('red', 4, 5);
end;

procedure TDriver.Turbo;
begin
  FBay.Tune(1);
end;

procedure TDriver.TurboBoth;
begin
  FBay.Tune(1, 2);
end;

procedure TDriver.Library;
begin
  FBay.Tune(1, 2, 3);
end;

procedure TDriver.Misfit;
begin
  FBay.Wash(1, 2, 3);
end;

procedure TDriver.Reach;
begin
  FWide.Wash(True);
end;

procedure TDriver.Titles;
begin
  Title('Rovers');
end;

procedure TDriver.Speak;
begin
  Announce('goal');
end;

procedure TDriver.Shoot;
begin
  Kick(3);
end;

procedure TDriver.Read(Item: TObject);
begin
  TBay(Item).Wash(True);
end;

procedure TDriver.Cast(Item: TObject);
begin
  if TBay(Item) = nil then Exit;
end;

procedure TDriver.BuildEmpty;
begin
  FBay := TBay.Create;
end;

procedure TDriver.BuildOwned;
begin
  FBay := TBay.Create(Self);
end;

procedure TDriver.BuildFrom;
begin
  FBay := TBay.CreateFrom(FWide);
end;

procedure TDriver.BuildWide;
begin
  FWide := TWideBay.Create(Self);
end;

procedure TDriver.Pick;
var
  Kind: TClass;
begin
  Kind := ShopBay;
end;

procedure TDriver.Omitted;
begin
  FBay.Wash(Hard := True);
end;

procedure TDriver.Indexed;
var
  N: Integer;
begin
  N := FBay.Rows[1];
end;

end.
`,
  "Source/Lanes.pas": `unit Lanes;

interface

type
  ILane = interface
    procedure Rinse(Hard: Boolean = True);
    procedure Dry(Hard: Boolean);
  end;

  TLane = class(TInterfacedObject, ILane)
  public
    procedure Rinse(Hard: Boolean);
    procedure Dry(Hard: Boolean);
{$IFDEF TURBO}
    procedure Tow(Car: Integer);
{$ELSE}
    procedure Tow(Car, Hours: Integer);
{$ENDIF}
    procedure Lift(A: Integer{$IFDEF TURBO}; B: Integer{$ELSE}; B, C: Integer{$ENDIF});
    procedure Push(A: Integer(*$IFDEF TURBO*); B: Integer(*$ENDIF*));
    procedure Pull(A: Integer);
  end;

{$IFDEF TURBO}
procedure Honk(Loud, Long: Boolean);
{$ELSE}
procedure Honk(const Tune: string = ');'); {$ENDIF}

procedure Check(Good: Boolean); overload;
procedure Check(Good: Boolean; const Text: string); overload;
procedure Report(First, Second, Third: Boolean);

implementation

procedure TLane.Rinse(Hard: Boolean);
begin
end;

procedure TLane.Dry(Hard: Boolean);
begin
end;

{$IFDEF TURBO}
procedure TLane.Tow(Car: Integer);
{$ELSE}
procedure TLane.Tow(Car, Hours: Integer);
{$ENDIF}
begin
end;

procedure TLane.Lift(A: Integer{$IFDEF TURBO}; B: Integer{$ELSE}; B, C: Integer{$ENDIF});
begin
end;

procedure TLane.Push(A: Integer(*$IFDEF TURBO*); B: Integer(*$ENDIF*));
begin
end;

procedure TLane.Pull(A: Integer);
begin
end;

procedure Honk;
begin
end;

procedure Check(Good: Boolean);
begin
end;

procedure Check(Good: Boolean; const Text: string);
begin
end;

procedure Report(First, Second, Third: Boolean);
begin
end;

end.
`,
  "Source/Wardens.pas": `unit Wardens;

interface

uses Lanes;

type
  TWarden = class
  private
    FLane: ILane;
    FTrack: TLane;
  public
    procedure RinseSoft;
    procedure DrySoft;
    procedure TowOne;
    procedure TowTwo;
    procedure TowThree;
    procedure LiftThree;
    procedure LiftFour;
    procedure PushOne;
    procedure PullTwo;
    procedure HonkOne;
    procedure HonkThree;
    procedure Compare(Goals, Limit: Integer);
    procedure CompareBoth(Goals, Limit: Integer);
    procedure CompareTwice(Goals, Limit: Integer);
    procedure CompareAlone(Goals, Limit: Integer);
    procedure Generic;
    procedure Unclear(Goals, Limit: Integer);
  end;

implementation

procedure TWarden.RinseSoft;
begin
  FLane.Rinse;
end;

procedure TWarden.DrySoft;
begin
  FLane.Dry;
end;

procedure TWarden.TowOne;
begin
  FTrack.Tow(1);
end;

procedure TWarden.TowTwo;
begin
  FTrack.Tow(1, 2);
end;

procedure TWarden.TowThree;
begin
  FTrack.Tow(1, 2, 3);
end;

procedure TWarden.LiftThree;
begin
  FTrack.Lift(1, 2, 3);
end;

procedure TWarden.LiftFour;
begin
  FTrack.Lift(1, 2, 3, 4);
end;

procedure TWarden.PushOne;
begin
  FTrack.Push(1);
end;

procedure TWarden.PullTwo;
begin
  FTrack.Pull(1, 2);
end;

procedure TWarden.HonkOne;
begin
  Honk('goal');
end;

procedure TWarden.HonkThree;
begin
  Honk(1, 2, 3);
end;

procedure TWarden.Compare(Goals, Limit: Integer);
begin
  Check(Goals < Limit, 'too many');
end;

procedure TWarden.CompareBoth(Goals, Limit: Integer);
begin
  Check(not Goals < Limit, Join(1, 2));
end;

procedure TWarden.CompareTwice(Goals, Limit: Integer);
begin
  Report(Goals < Limit, FTrack = nil, Limit > 3);
end;

procedure TWarden.CompareAlone(Goals, Limit: Integer);
begin
  Check((Goals < Limit));
end;

procedure TWarden.Generic;
begin
  Check(TPair<Integer, string>.Create(1, 'a').Good);
end;

procedure TWarden.Unclear(Goals, Limit: Integer);
begin
  Check(Goals < Limit, Limit > (3));
end;

end.
`,
};

describe("the argument count of a Pascal call", () => {
  let scan: Scan;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  });
  afterAll(async () => {
    await scan.done();
  });

  const reached = (caller: string) => scan.summary.symbolLinks!.filter((l) => l.sourceSymbol.replace(/\(.*/, "") === caller)
    .map((l) => `${l.overloadsFit ? "tie " : ""}${FILES[l.targetFile]!.split("\n")[l.targetLine - 1]!.trim()}`).sort();

  const fileOf = async (path: string): Promise<FileAnalysis> => JSON.parse(await readFile(join(scan.out, `${path}.json`), "utf8")) as FileAnalysis;

  const HARD = "procedure TBay.Wash(Hard: Boolean);";
  const SOFT = "procedure TBay.Wash;";

  it("chooses the overload, a call without a list passing nothing", () => {
    expect(reached("TDriver.Hard")).toEqual([HARD]);
    expect(reached("TDriver.Soft")).toEqual([SOFT]);
    expect(reached("TDriver.Empty")).toEqual([SOFT]);
    expect(reached("TDriver.Spelled")).toEqual([SOFT]);
    expect(reached("TDriver.Commented")).toEqual([HARD]);
    expect(reached("TDriver.Chosen")).toEqual([HARD, SOFT]);
    expect(reached("TDriver.Read")).toContain(HARD);
  });

  it("counts an open array as one argument and leaves out a default", () => {
    expect(reached("TDriver.Lists")).toEqual(["procedure TBay.Paint(const Colors: array of Integer; Coats: Integer);"]);
    expect(reached("TDriver.Named")).toEqual(["procedure TBay.Paint(const Name: string; Coats, Hours: Integer);"]);
  });

  it("hands every parameter on with a bare inherited, the written ones otherwise", () => {
    expect(reached("TWideBay.Fix")).toEqual(["procedure TBay.Fix(A, B: Integer);"]);
    expect(reached("TWideBay.Polish")).toEqual(["procedure TBay.Fix(A: Integer);", SOFT]);
    expect(reached("TWideBay.constructor")).toEqual(["constructor TBay.Create(Owner: TObject);"]);
  });

  it("reaches the base's overload where the class's own takes another count, and none where no overload does", () => {
    expect(reached("TDriver.Reach")).toEqual([HARD]);
    expect(reached("TDriver.Misfit")).toEqual([]);
    expect(reached("TDriver.Library")).toEqual([]);
  });

  it("takes a parameter some builds do not have as one a call may leave out", () => {
    const tune = "procedure TBay.Tune(A: Integer{$IFDEF TURBO}; B: Integer{$ENDIF});";
    expect(reached("TDriver.Turbo")).toEqual([tune]);
    expect(reached("TDriver.TurboBoth")).toEqual([tune]);
  });

  it("reads a unit routine's defaults and parameters from its interface header", async () => {
    expect(reached("TDriver.Titles")).toEqual(["function Title(const Club: string; const Caption: string): string;"]);
    expect(reached("TDriver.Speak")).toEqual(["procedure Announce;"]);
    expect(reached("TDriver.Shoot")).toEqual(["procedure Kick;"]);
    const announce = (await fileOf("Source/Garages.pas")).functions.find((f) => f.name === "Announce")!;
    expect(announce.params.map((p) => [p.name, p.defaultValue])).toEqual([["Text", null], ["Loud", "True"]]);
  });

  it("runs the constructor of the count, by its own name", () => {
    expect(reached("TDriver.BuildEmpty")).toEqual(["constructor TBay.Create;"]);
    expect(reached("TDriver.BuildOwned")).toEqual(["constructor TBay.Create(Owner: TObject);"]);
    expect(reached("TDriver.BuildFrom")).toEqual(["constructor TBay.CreateFrom(Other: TBay; Deep: Boolean);"]);
  });

  it("keeps a constructor of another name apart from Create", async () => {
    const bay = (await fileOf("Source/Garages.pas")).classes.find((c) => c.name === "TBay")!;
    expect(bay.methods.filter((m) => /create|constructor/i.test(m.name)).map((m) => [m.name, m.isConstructor ?? false]))
      .toEqual([["constructor", false], ["constructor", false], ["CreateFrom", true]]);
  });

  it("stays on the class where it runs none of its own constructors", () => {
    expect(reached("TDriver.BuildWide")).toEqual(["TWideBay = class(TBay)"]);
    expect(reached("TDriver.Pick")).toEqual(["ShopBay = class(TBay)"]);
    expect(reached("TDriver.Cast")).toEqual(["TBay = class"]);
  });

  it("states no count for a list it does not read whole, and no call for an index", async () => {
    const { classes } = await fileOf("Source/Drivers.pas");
    const calls = (name: string) => classes[0]!.methods.find((m) => m.name === name)!.calls;
    expect(calls("Omitted").find((c) => c.name === "FBay.Wash")?.argCount).toBeUndefined();
    expect(calls("Hard").find((c) => c.name === "FBay.Wash")?.argCount).toBe(1);
    expect(calls("Indexed").every((c) => c.argCount === undefined)).toBe(true);
  });

  it("counts the arguments after a comparison, which reads as a generic name without its end", async () => {
    const CHECK = "procedure Check(Good: Boolean);";
    const CHECK_TEXT = "procedure Check(Good: Boolean; const Text: string);";
    expect(reached("TWarden.Compare")).toEqual([CHECK_TEXT]);
    expect(reached("TWarden.CompareBoth")).toEqual([CHECK_TEXT]);
    expect(reached("TWarden.CompareTwice")).toEqual(["procedure Report(First, Second, Third: Boolean);"]);
    expect(reached("TWarden.CompareAlone")).toEqual([CHECK]);
    expect(reached("TWarden.Generic")).toEqual([CHECK]);
    // `Pair<A, B>(3)` is written alike: no count is stated, so the call rests on none for certain.
    const warden = (await fileOf("Source/Wardens.pas")).classes.find((c) => c.name === "TWarden")!;
    expect(warden.methods.find((m) => m.name === "Unclear")!.calls.find((c) => c.name === "Check")!.argCount).toBeUndefined();
  });

  it("takes the header each build has where a directive writes two", async () => {
    const TOW = "procedure TLane.Tow(Car: Integer);";
    expect(reached("TWarden.TowOne")).toEqual([TOW]);
    expect(reached("TWarden.TowTwo")).toEqual([TOW]);
    expect(reached("TWarden.TowThree")).toEqual([]);
    expect(reached("TWarden.LiftThree")).toHaveLength(1);
    expect(reached("TWarden.LiftFour")).toEqual([]);
    expect(reached("TWarden.PushOne")).toHaveLength(1);
    expect(reached("TWarden.HonkOne")).toEqual(["procedure Honk;"]);
    expect(reached("TWarden.HonkThree")).toEqual([]);
    // A routine with one header is held to it.
    expect(reached("TWarden.PullTwo")).toEqual([]);
    const lane = (await fileOf("Source/Lanes.pas")).classes.find((c) => c.name === "TLane")!;
    expect(lane.methods.find((m) => m.name === "Tow")!.params.map((p) => [p.name, p.optional ?? false])).toEqual([["Car", false], ["Hours", true]]);
  });

  it("reaches the implementation where only the interface gives the default", () => {
    expect(reached("TWarden.RinseSoft")).toEqual(["procedure TLane.Rinse(Hard: Boolean);"]);
    expect(reached("TWarden.DrySoft")).toEqual([]);
  });
});
