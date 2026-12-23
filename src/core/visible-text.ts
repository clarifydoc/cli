/**
 * Text of the analyzed code, as it is shown to an agent or on a terminal.
 *
 * A comment, a string or a file name can hold characters a person does not see and a model or a terminal acts on: Unicode tag
 * characters that spell a sentence, bidirectional overrides, zero-width characters, escape codes. Here they come out as
 * `\u{…}`, so the reader sees that they are there and nothing applies them. Used at the output boundary only (an MCP answer,
 * a printed line, a Markdown cell); the analysis on disk keeps the raw text.
 */

/** Subdivision flags are spelled with tag characters. Only the three in general use are a picture; any other run is text. */
const FLAG = ["gbeng", "gbsct", "gbwls"]
  .map((region) => `\\u{1f3f4}${[...region].map((c) => `\\u{${(0xe0000 + c.charCodeAt(0)).toString(16)}}`).join("")}\\u{e007f}`)
  .join("|");

/**
 * What can hide: C0 and C1 controls (tab, newline and a CRLF's return aside), everything Unicode lists as ignorable
 * when it is displayed (zero-width characters, tags, variation selectors, fillers, bidi isolates), the bidi marks, line and paragraph
 * separators, annotation anchors, and half of a surrogate pair, which is no text at all.
 */
const HIDDEN_CLASS =
  "\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f\\u200e\\u200f\\u2028-\\u202e\\u2066-\\u2069\\ufff9-\\ufffb\\p{Cs}\\p{Default_Ignorable_Code_Point}";
const HIDDEN = new RegExp(`${FLAG}|\\r(?!\\n)|[${HIDDEN_CLASS}]`, "gu");
const HIDDEN_ONE = new RegExp(`^[${HIDDEN_CLASS}]$`, "u");
/** Printable ASCII, tab and line breaks: most answers, which are returned as they are. */
const MAY_HIDE = /[^\t\n\x20-\x7e]/;

/** Scripts whose letters join, or are kept from joining, with U+200C / U+200D. */
const JOINING = scripts("Arab Syrc Mong Nkoo Mand Adlm Rohg Deva Beng Guru Gujr Orya Taml Telu Knda Mlym Sinh Khmr Mymr Tibt Java Bali Lana");
/** Scripts written without spaces, where U+200B marks a word end. */
const UNSPACED = scripts("Thai Laoo Khmr Mymr Tibt Java Bali Lana");
const MONGOLIAN = scripts("Mong");
const KHMER = scripts("Khmr");

function scripts(codes: string): RegExp {
  const any = codes.split(" ").map((s) => `\\p{Script_Extensions=${s}}`).join("");
  return new RegExp(`^(?=[\\p{L}\\p{M}])[${any}]$`, "u");
}

const EMOJI_END = /^[\p{Extended_Pictographic}\p{Emoji_Modifier}]$/u;
const EMOJI_START = /^\p{Extended_Pictographic}$/u;
const SYMBOL = /^\p{S}$/u;
const EMOJI = /^\p{Emoji}$/u;
const HAN = /^\p{Script=Han}$/u;
/** Besides emoji and ideographs, what U+FE00 chooses a second form of. */
const TWO_FORMS = /^[\p{Sm}\p{Script=Myanmar}\p{Script=Phags_Pa}]$/u;
const MARK = /^\p{M}$/u;

/** The code point that ends before `at`, "" at the start of the text. */
function before(text: string, at: number): string {
  if (at <= 0) return "";
  const low = text.charCodeAt(at - 1);
  const pair = low >= 0xdc00 && low <= 0xdfff && at > 1 && text.charCodeAt(at - 2) >= 0xd800 && text.charCodeAt(at - 2) <= 0xdbff;
  return text.slice(pair ? at - 2 : at - 1, at);
}

function after(text: string, at: number): string {
  const code = text.codePointAt(at);
  return code === undefined ? "" : String.fromCodePoint(code);
}

/** Whether the writing itself needs this character here: a joined emoji, a joiner between Persian or Hindi letters, one variation selector. */
function belongs(c: string, text: string, at: number): boolean {
  const code = c.codePointAt(0)!;
  const prev = before(text, at);
  // A selector chooses a form of the character before it; anywhere else it is a hidden number from 0 to 255.
  if (code >= 0xe0100 && code <= 0xe01ef) return HAN.test(prev);
  if (code >= 0xfe00 && code <= 0xfe0f) return code >= 0xfe0e ? EMOJI.test(prev) || SYMBOL.test(prev) : HAN.test(prev) ? code <= 0xfe02 : code === 0xfe00 && TWO_FORMS.test(prev);
  const next = after(text, at + c.length);
  const beside = (script: RegExp): boolean => (script.test(prev) && !HIDDEN_ONE.test(next)) || (script.test(next) && !HIDDEN_ONE.test(prev));
  switch (code) {
    case 0x200d: {
      if (beside(JOINING)) return true;
      const base = prev === "\ufe0f" ? before(text, at - 1) : prev;
      return EMOJI_END.test(base) && EMOJI_START.test(next);
    }
    case 0x200c:
      // Typed twice between two letters, a common slip, it is still the one the writing needs.
      if (next === c) return JOINING.test(prev) && JOINING.test(after(text, at + 2));
      if (prev === c) return JOINING.test(next) && JOINING.test(before(text, at - 1));
      return beside(JOINING);
    case 0x200b:
      return beside(UNSPACED);
    case 0x180b:
    case 0x180c:
    case 0x180d:
    case 0x180e:
    case 0x180f:
      return beside(MONGOLIAN);
    case 0x17b4:
    case 0x17b5:
      return beside(KHMER);
    case 0x034f:
      return MARK.test(prev) && !HIDDEN_ONE.test(prev);
    default:
      return false;
  }
}

const escaped = (c: string): string => `\\u{${c.codePointAt(0)!.toString(16)}}`;

function reveal(text: string, spell: (c: string) => string): string {
  if (!MAY_HIDE.test(text)) return text;
  // A flag is the one match longer than one code point.
  return text.replace(HIDDEN, (c: string, at: number) => (c.length > 2 || belongs(c, text, at) ? c : spell(c)));
}

/** `text` with every hidden character shown as `\u{…}`. Tab and newline stay; what emoji, Persian or Hindi need stays. */
export function visibleText(text: string): string {
  return reveal(text, escaped);
}

/** A name (a path, a route, a symbol) as one line: a line break in it is shown too, so it cannot start a line of its own. */
export function visibleName(name: string): string {
  return visibleText(name).replace(/[\r\n]/g, escaped);
}

/** Every string of a result, as `visibleName` shows it: for a printer that writes one row per name. Keys stay as they are. */
export function visibleNames<T>(value: T): T {
  if (typeof value === "string") return visibleName(value) as T;
  if (Array.isArray(value)) return value.map((v) => visibleNames(v)) as T;
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [visibleNames(k), visibleNames(v)])) as T;
  if (value instanceof Set) return new Set([...value].map((v) => visibleNames(v))) as T;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visibleNames(v)])) as T;
}

/** A JSON document with its hidden characters in JSON's own `\uXXXX` form: it parses to the same value. */
export function visibleJsonText(json: string): string {
  return reveal(json, (c) => [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));
}

/** An XML document with its hidden characters as character references: it parses to the same value. */
export function visibleXmlText(xml: string): string {
  return reveal(xml, (c) => `&#x${c.codePointAt(0)!.toString(16)};`);
}

/** `JSON.stringify` for an output a person or an agent reads. */
export function visibleJson(value: unknown, indent?: number): string {
  return visibleJsonText(JSON.stringify(value, null, indent));
}

/** The text a shown name stands for: each `\\u{…}` of a hidden character or a line break is that character again. */
export function meantName(shown: string): string {
  if (!shown.includes("\\u{")) return shown;
  return shown.replace(/\\u\{([0-9a-f]{1,6})\}/g, (spelled, hex: string) => {
    const code = parseInt(hex, 16);
    const c = code <= 0x10ffff ? String.fromCodePoint(code) : "";
    return c === "\n" || c === "\r" || HIDDEN_ONE.test(c) ? c : spelled;
  });
}

/**
 * The first `max` characters of `text`, never half of a surrogate pair, and without a joiner left hanging after the first
 * part of a joined emoji.
 */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = Math.max(0, max);
  const isHigh = (i: number): boolean => i >= 0 && text.charCodeAt(i) >= 0xd800 && text.charCodeAt(i) <= 0xdbff;
  const next = text.charCodeAt(end);
  if (isHigh(end - 1) && next >= 0xdc00 && next <= 0xdfff) end--;
  if (text.charCodeAt(end - 1) === 0x200d) end--;
  return text.slice(0, end);
}
