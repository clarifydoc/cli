import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { scanFiles } from "../../../core/scan-testkit.js";

/**
 * A class that declares its own property of a name (`property Boost: U read FBoost`, a field read) answers a read of that
 * name on a value of the class: the property its interface reads through a getter (`property Boost: U read GetBoost`)
 * is not what runs, so the read draws no link to the interface's getter, also where a class of another generic arity
 * shares the name (`TCarHook<T>`). A read through the interface type still
 * reaches it. (real-repo FP)
 */
const FILES: Record<string, string> = {
  "Source/CarHooks.pas": `unit CarHooks;

interface

type
  ICarHook<T, U> = interface(IInterface)
    ['{8E1D3B5A-7F1C-4C2B-9A55-1D2E3F4A5B6C}']
    function GetEngine(): T;
    function GetBoost(): U;
    property Engine: T read GetEngine;
    property Boost: U read GetBoost;
  end;

  TCarHook<T, U> = class(TInterfacedObject, ICarHook<T, U>)
  private
    FEngine: T;
    FBoost: U;
  protected
    function GetEngine(): T;
    function GetBoost(): U;
  public
    property Boost: U read FBoost;
    property Engine: T read FEngine;
  end;

  TCarHook<T> = class(TCarHook<T, Pointer>)
  public
    constructor Create(const AEngine: T);
  end;

implementation

constructor TCarHook<T>.Create(const AEngine: T);
begin
  inherited Create;
end;

function TCarHook<T, U>.GetEngine(): T;
begin
  Result := FEngine;
end;

function TCarHook<T, U>.GetBoost(): U;
begin
  Result := FBoost;
end;

end.
`,
  "Test/uGarage.pas": `unit uGarage;

interface

uses
  CarHooks;

implementation

type
  TTune = function(a, b: Integer): Integer;

var
  FHook: TCarHook<TTune, Integer>;
  FShared: ICarHook<TTune, Integer>;

function Tune(a, b: Integer): Integer;
begin
  Result := FHook.Engine(a, FHook.Boost);
end;

function TuneShared(a, b: Integer): Integer;
begin
  Result := FShared.Engine(a, FShared.Boost);
end;

end.
`,
};

describe("Pascal property a class declares over its interface's getter", () => {
  let scan: Awaited<ReturnType<typeof scanFiles>>;
  beforeAll(async () => {
    scan = await scanFiles(FILES);
  }, 180_000);
  afterAll(async () => {
    await scan.done();
  });

  const linksOf = (symbol: string) =>
    (scan.summary.symbolLinks ?? [])
      .filter((l) => l.sourceSymbol === symbol)
      .map((l) => `${l.callName} -> ${l.targetSymbol}`)
      .sort();

  it("draws no link from a class-typed read to the interface's getter", () => {
    expect(linksOf("Tune").filter((l) => l.includes("ICarHook"))).toEqual([]);
  });

  it("reaches the getter through the interface type", () => {
    expect(linksOf("TuneShared").filter((l) => l.includes("ICarHook"))).toEqual(["FShared.Boost -> ICarHook.GetBoost", "FShared.Engine -> ICarHook.GetEngine"]);
  });
});
