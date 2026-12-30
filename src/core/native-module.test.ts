import { describe, expect, it } from "vitest";
import { nativeCalls, nativeInstance, textWriter, type TextPiece } from "./native-module.js";

/** A writer over a module of its own, and what was asked of the module. */
function garage() {
  const { exports } = nativeInstance("go-reader");
  const asked: string[] = [];
  const put = textWriter({
    ...exports,
    alloc: (size) => (asked.push(`alloc ${size}`), exports.alloc(size)),
    dealloc: (ptr, size) => (asked.push(`dealloc ${size}`), exports.dealloc(ptr, size)),
  });
  /** The bytes that lie where the writer says the text is. */
  const written = (...text: TextPiece[]): Buffer => {
    const { ptr, length } = put(...text);
    return Buffer.from(new Uint8Array(exports.memory.buffer, ptr, length));
  };
  return { exports, asked, written };
}

it("texts go into one buffer of the module as UTF-8, and a longer one gets a larger buffer", () => {
  const { exports, asked, written } = garage();
  // An empty text, letters of one to four bytes, half a pair, and a text that fills its room to the last byte.
  for (const text of ["", "Club", "Fußball ⚽ 🏎", "half \ud83c of it", "\ud83c\udfce", "⚽".repeat(1 << 16), "goal"]) {
    expect(written(text)).toEqual(Buffer.from(text));
  }
  expect(asked).toEqual(["alloc 65536", "dealloc 65536", "alloc 196608"]);
  // The memory grows between two texts: the view of the first is gone, and the text is not.
  const { buffer } = exports.memory;
  exports.alloc(1 << 24);
  expect(exports.memory.buffer).not.toBe(buffer);
  expect(written("away")).toEqual(Buffer.from("away"));
});

it("pieces are written one behind the other, and bytes as they are", () => {
  const { asked, written } = garage();
  expect(written("Fußball\n", Buffer.from("⚽ goal"), "", new Uint8Array(0), "🏎")).toEqual(Buffer.from("Fußball\n⚽ goal🏎"));
  // Three bytes for each unit of a string, one for each byte.
  expect(written("goal", Buffer.alloc((1 << 17) - 12, "a")).length).toBe((1 << 17) - 8);
  expect(asked).toEqual(["alloc 65536", "dealloc 65536", "alloc 131072"]);
});

it("the buffer may lie behind the first 2 GB", () => {
  const { exports, written } = garage();
  for (let held = 0; held < 9; held++) exports.alloc(1 << 28);
  expect(written("Club")).toEqual(Buffer.from("Club"));
});

describe("the calls of a state", () => {
  /** A module that keeps what it is handed, and answers with the texts of `answers`, one after the other. */
  function pit(answers: string[] = []) {
    const { exports } = nativeInstance("go-reader");
    const handed: string[] = [];
    let [at, length] = [0, 0];
    const calls = nativeCalls({ exports: { ...exports, result_ptr: (state) => (expect(state).toBe(7), at), result_len: () => length }, said: () => said.text }, 7);
    const said = { text: "" };
    const take = (ptr: number, size: number): number => (handed.push(Buffer.from(new Uint8Array(exports.memory.buffer, ptr, size)).toString()), 0);
    const next = (): number => {
      const answer = answers.shift();
      if (answer === undefined) return 0;
      const bytes = Buffer.from(answer);
      at = exports.alloc(bytes.length);
      length = bytes.length;
      new Uint8Array(exports.memory.buffer, at, length).set(bytes);
      return answer.startsWith("{") ? 1 : -1;
    };
    return { exports, calls, handed, take, next, said };
  }

  it("a list goes over in lines, and is cut behind the one that makes a piece long enough", () => {
    const { calls, handed, take } = pit();
    calls.hand([], take);
    expect(handed).toEqual([]);
    const long = "⚽".repeat(1 << 20);
    calls.hand(["Club\n", { goals: 3 }, long, "away", null], take);
    expect(handed).toEqual([`"Club\\n"\n{"goals":3}\n"${long}"\n`, '"away"\nnull\n']);
    calls.hand([long], take);
    expect(handed).toHaveLength(3);
  });

  it("numbers go over four bytes each, in calls of a million bytes", () => {
    const { calls, exports } = pit();
    const taken: Int32Array[] = [];
    const take = (ptr: number, size: number): number => (taken.push(new Int32Array(exports.memory.buffer.slice(ptr, ptr + size))), 0);
    calls.handNumbers(() => {}, take);
    expect(taken).toEqual([]);
    const goals = Array.from({ length: (1 << 18) + 2 }, (_, at) => at - 7);
    calls.handNumbers((add) => goals.forEach(add), take);
    expect(taken.map((list) => list.length)).toEqual([1 << 18, 2]);
    expect(taken.flatMap((list) => [...list])).toEqual(goals);
    for (const no of [1.5, 2 ** 31, Number.NaN, undefined as never]) expect(() => calls.handNumbers((add) => add(no), take)).toThrow(`${no} is no whole number of four bytes`);
  });

  it("an answer in pieces is its lists by name, whatever the name", () => {
    const pieces = [{ part: "goals", items: [1, 2] }, { part: "goals", items: ["Fußball"] }, { part: "__proto__", items: [] }];
    const { calls, next } = pit(pieces.map((piece) => JSON.stringify(piece)));
    const lists = calls.lists(next);
    expect(Object.entries(lists)).toEqual([["goals", [1, 2, "Fußball"]], ["__proto__", []]]);
  });

  it("an error is what the module says of it, and a trap the message of the panic", () => {
    const { calls, next, said } = pit(["the pit is closed"]);
    expect(() => calls.lists(next)).toThrow(/^the pit is closed$/);
    const trap = (): never => { throw new WebAssembly.RuntimeError("unreachable"); };
    expect(() => calls.ask(trap)).toThrow(/^unreachable$/);
    said.text = "\nthread 'main' panicked at garage.rs:7:3:\nno such bay\n";
    expect(() => calls.askWith("Club", trap)).toThrow(/^thread 'main' panicked at garage\.rs:7:3: no such bay$/);
  });
});
