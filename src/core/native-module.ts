import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** What every module of `native/` exports beside its own functions. */
export interface NativeExports {
  memory: WebAssembly.Memory;
  _initialize?: () => void;
  alloc(len: number): number;
  dealloc(ptr: number, len: number): void;
}

/** An instance of a module. */
export interface NativeInstance<E extends NativeExports> {
  exports: E;
  /** What it wrote to its standard streams so far: the message of a panic. */
  said(): string;
}

/**
 * The WASI calls a module imports, answered without a file system or an environment: it reads only the buffer it is
 * handed. What it writes (the message of a panic) is handed to `write`, and an exit throws.
 */
function wasiImports(module: string, memory: () => WebAssembly.Memory, write: (bytes: Uint8Array) => void): WebAssembly.ModuleImports {
  const EBADF = 8;
  return {
    environ_get: () => 0,
    environ_sizes_get: (count: number, size: number) => {
      const view = new DataView(memory().buffer);
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    clock_time_get: (_id: number, _precision: bigint, out: number) => {
      new DataView(memory().buffer).setBigUint64(out, 0n, true);
      return 0;
    },
    random_get: (ptr: number, len: number) => {
      new Uint8Array(memory().buffer, ptr, len).fill(0);
      return 0;
    },
    fd_close: () => EBADF,
    fd_prestat_get: () => EBADF,
    fd_prestat_dir_name: () => EBADF,
    fd_seek: () => EBADF,
    fd_write: (_fd: number, iovs: number, count: number, written: number) => {
      const { buffer } = memory();
      const view = new DataView(buffer);
      let total = 0;
      for (let i = 0; i < count; i++) {
        const length = view.getUint32(iovs + i * 8 + 4, true);
        write(new Uint8Array(buffer, view.getUint32(iovs + i * 8, true), length));
        total += length;
      }
      view.setUint32(written, total, true);
      return 0;
    },
    proc_exit: (code: number) => {
      throw new Error(`${module} exited with ${code}`);
    },
  };
}

/** The module beside the bundle (`dist/native/`, scripts/copy-grammars.mjs), else the source tree's. */
function modulePath(name: string): string {
  const bundled = fileURLToPath(new URL(`./native/${name}.wasm`, import.meta.url));
  if (existsSync(bundled)) return bundled;
  return fileURLToPath(new URL(`../../native/${name}.wasm`, import.meta.url));
}

/** Whether the module is there: one that is not committed is built by whoever wants it. */
export const hasNativeModule = (name: string): boolean => existsSync(modulePath(name));

/** The compiled module `native/<name>.wasm`. */
export const nativeModule = (name: string): WebAssembly.Module => new WebAssembly.Module(readFileSync(modulePath(name)));

/** An instance of a module, whose memory and state are its own. */
export function nativeInstance<E extends NativeExports>(name: string, module = nativeModule(name)): NativeInstance<E> {
  let exports: E | null = null;
  let text = "";
  const decoder = new TextDecoder();
  const imports = wasiImports(name, () => exports!.memory, (bytes) => {
    text += decoder.decode(bytes, { stream: true });
  });
  exports = new WebAssembly.Instance(module, { wasi_snapshot_preview1: imports }).exports as unknown as E;
  exports._initialize?.();
  return { exports, said: () => text };
}

/** Refuses a module that was built for another version of what the two sides agree on. */
export function checkNativeVersion(name: string, version: number, expected: number): void {
  if (version !== expected) throw new Error(`${name} module is version ${version}, expected ${expected}`);
}

/** Gives a place in the memory of an instance with room for so many bytes: always the same one, moved where it has to grow. */
function room(x: NativeExports): (need: number) => { ptr: number; size: number } {
  let [ptr, size] = [0, 0];
  return (need) => {
    if (need > size || size === 0) {
      if (size > 0) x.dealloc(ptr, size);
      size = Math.max(need, size * 2, 1 << 16);
      // An address behind 2 GB comes back as a negative number.
      ptr = x.alloc(size) >>> 0;
    }
    return { ptr, size };
  };
}

/** A piece of a text: a string, or the bytes of one in UTF-8. */
export type TextPiece = string | Uint8Array;

/**
 * Writes texts into the memory of an instance, one at a time and as UTF-8, and says where the text lies. All of them go
 * into one buffer, which grows for a longer text. Pieces are written one behind the other: a long one is not copied into
 * a string with the others first, and bytes are taken as they are.
 */
export function textWriter(x: NativeExports, roomFor = room(x)): (...pieces: TextPiece[]) => { ptr: number; length: number } {
  const encoder = new TextEncoder();
  return (...pieces) => {
    // UTF-8 takes at most three bytes per UTF-16 code unit.
    const { ptr, size } = roomFor(pieces.reduce((sum, piece) => sum + (typeof piece === "string" ? piece.length * 3 : piece.length), 0));
    // A memory that has grown has a new buffer, so the view is made for each text.
    const view = new Uint8Array(x.memory.buffer, ptr, size);
    let length = 0;
    for (const piece of pieces) {
      if (typeof piece === "string") length += encoder.encodeInto(piece, view.subarray(length)).written;
      else {
        view.set(piece, length);
        length += piece.length;
      }
    }
    return { ptr, length };
  };
}

/** What a module exports that answers a call with a status, and keeps the text of the answer in a state of its own. */
export interface AnsweringExports extends NativeExports {
  result_ptr(state: number): number;
  result_len(state: number): number;
}

/** The status of a call: it is done, or a piece of a longer answer lies in the result. Any other is an error, whose text lies there. */
const [DONE, PIECE] = [0, 1];
/** A piece of an input is cut behind the line that makes it longer than this: the whole of it can be longer than any string. */
const PIECE_LENGTH = 1 << 20;

/** So many numbers go over in one call. */
const NUMBERS = 1 << 18;

/** A call of a module that is given a text, or a list of numbers, which lies in its memory. */
export type TextCall = (ptr: number, length: number) => number;

/** The calls of one state of a module. */
export interface NativeCalls {
  /** Makes a call. Throws what the module says where it fails: its error, or the message of its panic. */
  ask(call: () => number): number;
  /** Makes a call with a text, or with the pieces of one. `further`: the statuses that are an answer of this call besides those of every call. */
  askWith(text: TextPiece | readonly TextPiece[], call: TextCall, further?: readonly number[]): number;
  /** Hands over a list, each value a line of JSON, in as many calls as its length takes. An empty list takes none. */
  hand(values: Iterable<unknown>, take: TextCall): void;
  /**
   * Hands over a list of whole numbers, four bytes each, the lowest first, in as many calls as its length takes. `write`
   * gets the function that adds one. An empty list takes no call.
   */
  handNumbers(write: (add: (number: number) => void) => void, take: TextCall): void;
  /** What the last call gave. It lies in the memory of the module until the next one. */
  result(): Uint8Array;
  /** The same as text. */
  text(): string;
  /** Takes an answer that comes in pieces, `{"part": <name>, "items": [...]}` each: its lists by name. */
  lists(next: () => number): Record<string, unknown[]>;
}

/** The calls of a state that the module has opened. All texts go through one buffer. */
export function nativeCalls({ exports: x, said }: NativeInstance<AnsweringExports>, state: number): NativeCalls {
  // A mark at the start of an answer (U+FEFF) is a sign of it: a reason can begin with a piece of a file.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const roomFor = room(x);
  const put = textWriter(x, roomFor);
  const result = (): Uint8Array => new Uint8Array(x.memory.buffer, x.result_ptr(state) >>> 0, x.result_len(state));
  const text = (): string => decoder.decode(result());
  const ask = (call: () => number, further: readonly number[] = []): number => {
    let status: number;
    try {
      status = call();
    } catch (error) {
      // A panic writes its message before it traps, in two lines.
      throw new Error(said().trim().replace(/\s*\n\s*/g, " ") || (error as Error).message);
    }
    if (status !== DONE && status !== PIECE && !further.includes(status)) throw new Error(text());
    return status;
  };
  const askWith: NativeCalls["askWith"] = (given, call, further) => {
    const { ptr, length } = typeof given === "string" || given instanceof Uint8Array ? put(given) : put(...given);
    return ask(() => call(ptr, length), further);
  };
  return {
    ask: (call) => ask(call),
    askWith,
    hand(values, take) {
      let lines = "";
      for (const value of values) {
        lines += `${JSON.stringify(value)}\n`;
        if (lines.length < PIECE_LENGTH) continue;
        askWith(lines, take);
        lines = "";
      }
      if (lines) askWith(lines, take);
    },
    handNumbers(write, take) {
      const numbers = new DataView(new ArrayBuffer(NUMBERS * 4));
      let length = 0;
      const send = (): void => {
        const { ptr } = roomFor(length);
        new Uint8Array(x.memory.buffer, ptr, length).set(new Uint8Array(numbers.buffer, 0, length));
        ask(() => take(ptr, length));
        length = 0;
      };
      write((number) => {
        if (number !== (number | 0)) throw new Error(`${number} is no whole number of four bytes`);
        numbers.setInt32(length, number, true);
        length += 4;
        if (length === numbers.byteLength) send();
      });
      if (length > 0) send();
    },
    result,
    text,
    lists(next) {
      const lists: Record<string, unknown[]> = Object.create(null);
      while (ask(next) === PIECE) {
        const { part, items } = JSON.parse(text()) as { part: string; items: unknown[] };
        const list = (lists[part] ??= []);
        for (const item of items) list.push(item);
      }
      return lists;
    },
  };
}
