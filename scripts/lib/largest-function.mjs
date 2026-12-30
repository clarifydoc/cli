/**
 * The largest function body, in bytes, a module of native/ may hold. V8's optimizing compiler needs memory far out of
 * proportion to such a body, so the CLI keeps a grammar above it on the baseline tier (`BASELINE_ONLY_BODY_BYTES` in
 * src/parsers/parser-manager.ts, the same number: a test compares them). A module of native/ stays below it instead.
 */
export const LARGEST_BODY_BYTES = 60_000;

/** The size of the largest function body in the code section of a WebAssembly binary. */
export function largestBody(bytes) {
  let pos = 8; // magic and version
  const u32 = () => {
    let result = 0;
    for (let scale = 1; ; scale *= 128) {
      if (pos >= bytes.length) throw new Error("the WebAssembly binary ends inside a number");
      const byte = bytes[pos++];
      result += (byte & 0x7f) * scale;
      if (byte < 0x80) return result;
    }
  };
  while (pos < bytes.length) {
    const id = bytes[pos++];
    const end = u32() + pos;
    if (id === 10) {
      let largest = 0;
      for (let n = u32(); n > 0; n--) {
        const body = u32();
        largest = Math.max(largest, body);
        pos += body;
      }
      return largest;
    }
    pos = end;
  }
  throw new Error("the WebAssembly binary has no code section");
}
