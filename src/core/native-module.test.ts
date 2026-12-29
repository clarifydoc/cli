import { expect, it } from "vitest";
import { nativeInstance, textWriter } from "./native-module.js";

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
  const written = (text: string): Buffer => {
    const { ptr, length } = put(text);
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

it("the buffer may lie behind the first 2 GB", () => {
  const { exports, written } = garage();
  for (let held = 0; held < 9; held++) exports.alloc(1 << 28);
  expect(written("Club")).toEqual(Buffer.from("Club"));
});
