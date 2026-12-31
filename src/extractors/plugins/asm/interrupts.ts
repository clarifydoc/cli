/**
 * The system services a program asks for by an interrupt: the vector says which system, a number put in `ah` or `ax`
 * just before says which service. Only a number read off the straight run of instructions before the interrupt counts:
 * a label (another path may arrive there), a call, and an instruction that may write `ax` forget it.
 */

/** Per vector: whether `ah` (or all of `ax`) chooses, and the services by that number. */
interface Vector {
  by: "ah" | "ax";
  services: Readonly<Record<number, string>>;
}

const VECTORS: Readonly<Record<number, Vector>> = {
  // Video BIOS
  0x10: {
    by: "ah",
    services: {
      0x00: "set video mode", 0x01: "set cursor shape", 0x02: "set cursor position", 0x03: "get cursor position", 0x05: "select display page",
      0x06: "scroll window up", 0x07: "scroll window down", 0x08: "read character and attribute", 0x09: "write character and attribute",
      0x0a: "write character", 0x0b: "set colour palette", 0x0c: "write pixel", 0x0d: "read pixel", 0x0e: "write character as teletype",
      0x0f: "get video mode", 0x10: "palette registers", 0x11: "character generator", 0x12: "alternate select", 0x13: "write string",
      0x1a: "display combination", 0x1b: "video state information", 0x1c: "save or restore video state",
    },
  },
  // Disk BIOS
  0x13: {
    by: "ah",
    services: {
      0x00: "reset disk", 0x01: "get disk status", 0x02: "read sectors", 0x03: "write sectors", 0x04: "verify sectors", 0x05: "format track",
      0x08: "get drive parameters", 0x15: "get disk type", 0x16: "detect disk change",
    },
  },
  // Keyboard BIOS
  0x16: {
    by: "ah",
    services: {
      0x00: "read key", 0x01: "check for key", 0x02: "get shift flags", 0x03: "set typematic rate", 0x05: "push key",
      0x10: "read extended key", 0x11: "check for extended key", 0x12: "get extended shift flags",
    },
  },
  // DOS
  0x21: {
    by: "ah",
    services: {
      0x00: "terminate program", 0x01: "read character with echo", 0x02: "write character", 0x06: "direct console input or output",
      0x07: "direct character input", 0x08: "read character", 0x09: "write string", 0x0a: "read line", 0x0b: "check input status",
      0x0c: "flush input and read", 0x0d: "reset disk", 0x0e: "select drive", 0x0f: "open file by control block",
      0x10: "close file by control block", 0x11: "find first file by control block", 0x12: "find next file by control block",
      0x13: "delete file by control block", 0x16: "create file by control block", 0x17: "rename file by control block",
      0x19: "get current drive", 0x1a: "set disk transfer area", 0x1b: "get drive data", 0x1c: "get data of a drive",
      0x1f: "get drive parameter block", 0x25: "set interrupt vector", 0x26: "create program prefix", 0x29: "parse file name",
      0x2a: "get date", 0x2b: "set date", 0x2c: "get time", 0x2d: "set time", 0x2e: "set verify flag", 0x2f: "get disk transfer area",
      0x30: "get DOS version", 0x31: "terminate and stay resident", 0x32: "get parameter block of a drive", 0x33: "break flag and boot drive",
      0x34: "get InDOS flag address", 0x35: "get interrupt vector", 0x36: "get free disk space", 0x37: "switch character",
      0x38: "country information", 0x39: "create directory", 0x3a: "remove directory", 0x3b: "change directory", 0x3c: "create file",
      0x3d: "open file", 0x3e: "close file", 0x3f: "read file", 0x40: "write file", 0x41: "delete file", 0x42: "move file pointer",
      0x43: "file attributes", 0x44: "device control", 0x45: "duplicate file handle", 0x46: "redirect file handle",
      0x47: "get current directory", 0x48: "allocate memory", 0x49: "free memory", 0x4a: "resize memory block", 0x4b: "run program",
      0x4c: "exit program", 0x4d: "get exit code", 0x4e: "find first file", 0x4f: "find next file", 0x50: "set current program",
      0x51: "get current program", 0x52: "get list of lists", 0x54: "get verify flag", 0x55: "create child program prefix",
      0x56: "rename file", 0x57: "file date and time", 0x58: "memory allocation strategy", 0x59: "get extended error",
      0x5a: "create temporary file", 0x5b: "create new file", 0x5c: "lock or unlock file region", 0x5d: "network and share services",
      0x5e: "network machine name and printer", 0x5f: "network redirection", 0x60: "resolve path", 0x62: "get program prefix",
      0x65: "extended country information", 0x66: "code page", 0x67: "set handle count", 0x68: "commit file", 0x6c: "extended open file",
    },
  },
  // DOS protected mode interface
  0x31: {
    by: "ax",
    services: {
      0x0000: "allocate descriptors", 0x0001: "free descriptor", 0x0002: "map segment to descriptor", 0x0003: "get selector increment",
      0x0006: "get segment base", 0x0007: "set segment base", 0x0008: "set segment limit", 0x0009: "set descriptor access rights",
      0x000a: "create alias descriptor", 0x000b: "get descriptor", 0x000c: "set descriptor", 0x000d: "allocate specific descriptor",
      0x0100: "allocate DOS memory", 0x0101: "free DOS memory", 0x0102: "resize DOS memory", 0x0200: "get real mode interrupt vector",
      0x0201: "set real mode interrupt vector", 0x0202: "get exception handler", 0x0203: "set exception handler",
      0x0204: "get protected mode interrupt vector", 0x0205: "set protected mode interrupt vector", 0x0300: "simulate real mode interrupt",
      0x0301: "call real mode procedure", 0x0302: "call real mode interrupt procedure", 0x0303: "allocate real mode callback",
      0x0304: "free real mode callback", 0x0305: "get state save addresses", 0x0306: "get raw mode switch addresses",
      0x0400: "get DPMI version", 0x0500: "get free memory", 0x0501: "allocate memory block", 0x0502: "free memory block",
      0x0503: "resize memory block", 0x0600: "lock linear region", 0x0601: "unlock linear region", 0x0602: "mark region pageable",
      0x0603: "relock region", 0x0604: "get page size", 0x0702: "mark pages for paging", 0x0703: "discard pages",
      0x0800: "map physical address", 0x0900: "disable virtual interrupts", 0x0901: "enable virtual interrupts",
      0x0902: "get virtual interrupt state", 0x0a00: "get vendor entry point", 0x0b00: "set debug watchpoint",
      0x0b01: "clear debug watchpoint", 0x0b02: "get watchpoint state", 0x0b03: "reset watchpoint",
    },
  },
  // Mouse
  0x33: {
    by: "ax",
    services: {
      0x00: "reset mouse", 0x01: "show pointer", 0x02: "hide pointer", 0x03: "get pointer position and buttons", 0x04: "set pointer position",
      0x05: "get button presses", 0x06: "get button releases", 0x07: "set horizontal range", 0x08: "set vertical range",
      0x09: "set graphics pointer", 0x0a: "set text pointer", 0x0b: "read motion counters", 0x0c: "set event handler",
      0x0f: "set movement ratio", 0x14: "swap event handler", 0x15: "get state size", 0x16: "save mouse state", 0x17: "restore mouse state",
      0x1a: "set sensitivity", 0x1b: "get sensitivity", 0x21: "reset mouse software", 0x24: "get mouse information",
    },
  },
};

/** A number as the assemblers write it (`3Dh`, `0x3d`, `61`); null for an expression (`4Ch shl 8`). */
export function numberOf(text: string): number | null {
  const written = text.trim().toLowerCase();
  if (/^\d[\da-f]*h$/.test(written)) return parseInt(written, 16);
  if (/^0x[\da-f]+$/.test(written)) return parseInt(written.slice(2), 16);
  return /^\d+$/.test(written) ? parseInt(written, 10) : null;
}

/** Instructions that leave `ax` alone unless their first operand is part of it. */
const KEEPS_AX: ReadonlySet<string> = new Set([
  "mov", "movzx", "movsx", "lea", "lds", "les", "lfs", "lgs", "lss", "add", "adc", "sub", "sbb", "inc", "dec", "neg", "not", "and", "or", "xor", "shl", "shr", "sal", "sar", "rol",
  "ror", "rcl", "rcr", "pop", "push", "pusha", "pushad", "pushf", "pushfd", "popf", "popfd", "cmp", "test", "clc", "stc", "cmc", "cld", "std", "cli", "sti", "nop", "out",
  "stos", "stosb", "stosw", "stosd", "movs", "movsb", "movsw", "movsd", "cmps", "cmpsb", "scas", "scasb", "scasw", "assume", "errnz",
]);
const FIRST_OPERAND = /^[ \t]*(e?ax|a[hl])\b/i;
const PUT = /^[ \t]*(e?ax|a[hl])[ \t]*,[ \t]*(\S+)[ \t]*$/i;

/** What `ah` and `al` hold while the statements of a file go by. */
export class ServiceNumber {
  private high: number | null = null;
  private low: number | null = null;
  /** Per open conditional (`IFDEF`): what `ax` held before it, and whether an arm read so far left another number. */
  private readonly arms: Array<{ high: number | null; low: number | null; differs: boolean }> = [];

  /** A line that bounds a conditional arm. Each arm starts with what the conditional was entered with; one that changes it leaves the number unknown. */
  arm(bound: "if" | "else" | "endif"): void {
    const { high, low } = this;
    const open = this.arms[this.arms.length - 1];
    if (bound === "if") this.arms.push({ high, low, differs: false });
    if (bound === "if" || !open) return;
    open.differs ||= high !== open.high || low !== open.low;
    this.high = open.high;
    this.low = open.low;
    if (bound === "else") return;
    this.arms.pop();
    if (open.differs) this.forget();
  }

  forget(): void {
    this.high = this.low = null;
  }

  /** One instruction that is no interrupt; `branch`: a conditional jump, past which the run goes on, unless it lands a few bytes on (`jz $+4`). */
  step(op: string, rest: string, branch: boolean): void {
    if (branch) {
      if (rest.includes("$")) this.forget();
      return;
    }
    const put = op === "mov" ? PUT.exec(rest) : null;
    const zeroed = op === "xor" || op === "sub" ? /^[ \t]*(e?ax|a[hl])[ \t]*,[ \t]*(\w+)[ \t]*$/i.exec(rest) : null;
    const value = put ? numberOf(put[2]!) : zeroed && zeroed[1]!.toLowerCase() === zeroed[2]!.toLowerCase() ? 0 : null;
    const written = (put ?? zeroed ?? FIRST_OPERAND.exec(rest))?.[1]?.toLowerCase();
    if (!KEEPS_AX.has(op)) this.forget();
    else if (written && op !== "push" && op !== "cmp" && op !== "test") {
      if (written !== "al") this.high = value === null ? null : written === "ah" ? value : (value >> 8) & 0xff;
      if (written !== "ah") this.low = value === null ? null : value & 0xff;
    }
  }

  /** The service `int <operand>` asks for (`int 21h/3Dh open file`), null where the number or the service is not known. Registers hold its answer afterwards. */
  interrupt(operand: string): string | null {
    const number = numberOf(operand);
    const vector = number === null ? undefined : VECTORS[number];
    const { high, low } = this;
    this.forget();
    if (!vector || high === null || (vector.by === "ax" && low === null)) return null;
    const asked = vector.by === "ah" ? high : (high << 8) | low!;
    const service = vector.services[asked];
    const hex = (n: number, width: number): string => n.toString(16).toUpperCase().padStart(width, "0");
    return service ? `int ${hex(number!, 2)}h/${hex(asked, vector.by === "ah" ? 2 : 4)}h ${service}` : null;
  }
}
