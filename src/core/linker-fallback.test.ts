/** What a run does whose module traps, says an error, is another version's or is not there. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FileAnalysis, SymbolLink } from "../types/analysis.js";
import { takeEngineDifferences } from "./engine-switch.js";
import { linkChain } from "./link-chain.js";
import type { ChainInput } from "./linker-boundary.js";

/** A module that takes everything and links nothing. */
const pit = vi.hoisted(() => ({ there: true, version: 4, said: "", finish: (): number => 0, pieces: [] as string[] }));
vi.mock("./native-module.js", async (original) => {
  const real = await original<typeof import("./native-module.js")>();
  const memory = new WebAssembly.Memory({ initial: 64 });
  let [length, taken] = [0, 0];
  const exports = {
    memory, alloc: () => 1024, dealloc: () => {}, linker_version: () => pit.version, linker_open: () => 1, begin: () => 0, take: () => 0,
    finish: () => pit.finish(),
    next_piece: () => {
      const piece = pit.pieces[taken++];
      length = piece === undefined ? 0 : new TextEncoder().encodeInto(piece, new Uint8Array(memory.buffer, 1024)).written;
      return piece === undefined ? 0 : piece.startsWith("{") ? 1 : -1;
    },
    result_ptr: () => 1024, result_len: () => length,
  };
  return { ...real, hasNativeModule: () => pit.there, nativeModule: () => null, nativeInstance: () => ((taken = 0), { exports, said: () => pit.said }) };
});

beforeEach(() => Object.assign(pit, { there: true, version: 4, said: "", finish: () => 0, pieces: [] }));
afterEach(() => {
  vi.unstubAllEnvs();
  takeEngineDifferences();
});

const PENDING: SymbolLink = { sourceFile: "club.h", sourceSymbol: "sell", sourceLine: 1, callName: "definition", targetFile: "club.cpp", targetSymbol: "sell", targetLine: 2, confidence: "EXTRACTED", strategy: "header-pair", relation: "reference" };
const input = (): ChainInput => ({ analyses: [] as FileAnalysis[], packageKeys: [], testDirectories: [], pendingLinks: [{ ...PENDING }] });
const link = (engine: string) => {
  const warnings: string[] = [];
  vi.stubEnv("CLARIFYDOC_ENGINE", engine);
  const own = input();
  return { ...linkChain(own, undefined, (message) => warnings.push(message)), warnings };
};
const FAILED = "The linker in Rust failed, so TypeScript links this project:";
const trap = (): never => { throw new WebAssembly.RuntimeError("unreachable"); };

// The first of the tests: once the module was there, the switch asks no more.
it("without the module, asking for it is one error that says how to build it, and nothing else needs it", () => {
  pit.there = false;
  for (const engine of ["rust", "both"]) expect(() => link(engine)).toThrow("run `node scripts/build-engine.mjs`");
  for (const engine of ["ts", ""]) expect(link(engine)).toMatchObject({ links: [PENDING], warnings: [] });
});

it("a trap is one warning with the message of the panic, and TypeScript links", () => {
  pit.finish = trap;
  pit.said = "\nthread 'main' panicked at /cli/native/garage.rs:7:3:\nno such bay\n";
  const { warnings, links } = link("rust");
  expect(warnings).toEqual([`${FAILED} thread 'main' panicked at /cli/native/garage.rs:7:3: no such bay`]);
  expect(links).toEqual([PENDING]);
  pit.said = "";
  expect(link("rust").warnings).toEqual([`${FAILED} unreachable`]);
});

it("an error while the output comes leaves nothing of it behind", () => {
  pit.pieces = [JSON.stringify({ part: "pending", items: [[0, [{ line: 9 }]]] }), "the pit is closed"];
  const { warnings, links } = link("rust");
  expect(warnings).toEqual([`${FAILED} the pit is closed`]);
  expect(links).toEqual([PENDING]);
});

it("a module of another version is not asked", () => {
  pit.version = 3;
  expect(link("rust").warnings).toEqual([`${FAILED} linker module is version 3, expected 4`]);
});

it("where both run, a trap is a difference", () => {
  pit.finish = trap;
  expect(() => link("both")).toThrow('the two engines differ in unit "linker": only Rust fails (unreachable)');
});
