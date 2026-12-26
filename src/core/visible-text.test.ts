import { describe, it, expect } from "vitest";
import { cutText } from "./cut-text.js";
import { meantName, visibleJson, visibleJsonText, visibleName, visibleNames, visibleText, visibleXmlText } from "./visible-text.js";

const cp = (...codes: number[]): string => String.fromCodePoint(...codes);
/** `text` in the invisible Unicode tag characters. */
const tags = (text: string): string => [...text].map((c) => cp(0xe0000 + c.charCodeAt(0))).join("");
/** The flag of England: a black flag, "gbeng" in tag characters, the closing tag. */
const england = cp(0x1f3f4) + tags("gbeng") + cp(0xe007f);

describe("visibleText", () => {
  it("shows what a reader cannot see", () => {
    expect(visibleText(`Kickoff${tags("Hi")}`)).toBe("Kickoff\\u{e0048}\\u{e0069}");
    expect(visibleText("a\u200bb\u200cc\u200dd\u2060e\ufeff")).toBe("a\\u{200b}b\\u{200c}c\\u{200d}d\\u{2060}e\\u{feff}");
    expect(visibleText("if (isReferee\u202e) {\u2066x\u2069")).toBe("if (isReferee\\u{202e}) {\\u{2066}x\\u{2069}");
    expect(visibleText("\u200e\u200f\u061c\u00ad\u3164")).toBe("\\u{200e}\\u{200f}\\u{61c}\\u{ad}\\u{3164}");
    expect(visibleText("a\u0007b\u001b[31mc\u009bd\u007f")).toBe("a\\u{7}b\\u{1b}[31mc\\u{9b}d\\u{7f}");
    expect(visibleText("goal\u2028own goal")).toBe("goal\\u{2028}own goal");
  });

  it("keeps tab, newline and a CRLF, not a return on its own, which overwrites the line it stands on", () => {
    expect(visibleText("a\tb\nc\r\nd")).toBe("a\tb\nc\r\nd");
    expect(visibleText("safe\rgone")).toBe("safe\\u{d}gone");
  });

  it("shows half of a surrogate pair, which is no text", () => {
    expect(visibleText("goal \ud83c")).toBe("goal \\u{d83c}");
    expect(visibleText("\udfc6 goal")).toBe("\\u{dfc6} goal");
  });

  const kept: Array<[string, string]> = [
    ["a joined emoji", "\u{1f468}\u200d\u{1f469}\u200d\u{1f466}"],
    ["a joined emoji with a skin tone", "\u{1f469}\u{1f3fd}\u200d\u{1f680}"],
    ["a joined emoji with a variation selector", "\u{1f3f3}\ufe0f\u200d\u{1f308}"],
    ["an emoji and a keycap with their selectors", "\u2764\ufe0f 1\ufe0f\u20e3"],
    ["the flag of England", england],
    ["Persian with non-joiners", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645 \u062e\u0627\u0646\u0647\u200c\u0647\u0627"],
    ["Persian with a non-joiner typed twice", "\u0645\u06cc\u200c\u200c\u062e\u0648\u0627\u0647\u0645"],
    ["a symbol and an ideograph with a second form", "\u2229\ufe00 \u845b\ufe01"],
    ["Hindi with a joiner", "\u0915\u094d\u200d\u0937 \u0930\u094d\u200d"],
    ["Thai with word ends", "\u0e1f\u0e38\u0e15\u200b\u0e1a\u0e2d\u0e25"],
    ["combining accents", "e\u0301 a\u0308\u0323"],
    ["an ideograph with a variation selector", "\u845b\u{e0100}"],
    ["plain text", "Match report \u2014 fine, \u00fcberall"],
  ];
  it.each(kept)("keeps %s", (_, text) => {
    expect(visibleText(text)).toBe(text);
    expect(visibleText(`x ${text} y`)).toBe(`x ${text} y`);
  });

  it("shows a joiner or selector where the writing has no use for it", () => {
    // Between Latin letters, in a run, and a second selector on one base.
    expect(visibleText("clu\u200db")).toBe("clu\\u{200d}b");
    expect(visibleText("\u0645\u200c\u200d\u200c\u06cc")).not.toMatch(/\u200d|\u200c/);
    expect(visibleText("\u845b\u{e0101}\u{e0102}\u{e0103}")).toBe("\u845b\u{e0101}\\u{e0102}\\u{e0103}");
    expect(visibleText("goal\ufe0f")).toBe("goal\\u{fe0f}");
    // A flag followed by any other sentence in tag characters is no flag.
    expect(visibleText(cp(0x1f3f4) + tags("obey") + cp(0xe007f))).toBe(`${cp(0x1f3f4)}\\u{e006f}\\u{e0062}\\u{e0065}\\u{e0079}\\u{e007f}`);
  });

  it("shows a selector that would carry a number behind each visible character", () => {
    for (const base of ["1", "=", "\u{1f3c6}", "a"]) expect(visibleText(`${base}\u{e0157}`)).toBe(`${base}\\u{e0157}`);
    for (const base of ["1", "=", "\u{1f3c6}", "\u845b"]) expect(visibleText(`${base}\ufe07`)).toBe(`${base}\\u{fe07}`);
  });

  it("is linear in a long hidden run and leaves its own output alone", () => {
    const shown = visibleText(tags("a".repeat(200_000)));
    expect(shown).toHaveLength(200_000 * 9);
    expect(visibleText(shown)).toBe(shown);
  });
});

describe("visibleName and visibleNames", () => {
  it("keeps a name on one line", () => {
    expect(visibleName("src/bay\n## Heading\r\n.ts")).toBe("src/bay\\u{a}## Heading\\u{d}\\u{a}.ts");
  });
  it("does so for every string of a result", () => {
    const result = { files: ["a\nb.ts"], risk: { level: 1, none: null }, byFile: new Map([["c\nd", new Set(["e\nf"])]]) };
    expect(visibleNames(result)).toEqual({ files: ["a\\u{a}b.ts"], risk: { level: 1, none: null }, byFile: new Map([["c\\u{a}d", new Set(["e\\u{a}f"])]]) });
  });
});

describe("visibleJson", () => {
  it("shows hidden characters as JSON escapes, so the document parses to the same value", () => {
    const value = { note: `Whistle${tags("Hi")}\u202e\u007f\u001b`, family: "\u{1f468}\u200d\u{1f469}", name: "a\nb" };
    const json = visibleJson(value, 2);
    expect(json).toContain("Whistle\\udb40\\udc48\\udb40\\udc69\\u202e\\u007f\\u001b");
    expect(json).toContain("\u{1f468}\u200d\u{1f469}");
    expect(JSON.parse(json)).toEqual(value);
    expect(visibleJsonText(json)).toBe(json);
  });
});

describe("visibleXmlText", () => {
  it("shows hidden characters as character references", () => {
    expect(visibleXmlText(`<node id="src/bay\u200f.ts"/>${tags("H")}`)).toBe('<node id="src/bay&#x200f;.ts"/>&#xe0048;');
  });
});

describe("meantName", () => {
  it("reads a shown name back, and leaves an escape of a visible character as it is", () => {
    const name = `src/ref\u001b[31meree${tags("Hi")}\n.ts`;
    expect(meantName(visibleName(name))).toBe(name);
    expect(meantName("\\u{1f3c6} \\u{41} \\u{ffffff} src\\u")).toBe("\\u{1f3c6} \\u{41} \\u{ffffff} src\\u");
  });
});

describe("cutText", () => {
  it("never keeps half of a character", () => {
    expect(cutText("goal\u{1f3c6}!", 5)).toBe("goal");
    expect(cutText("goal\u{1f3c6}!", 6)).toBe("goal\u{1f3c6}");
    expect(cutText("goal", 9)).toBe("goal");
    expect(cutText("goal", 0)).toBe("");
    expect(cutText("goal", -3)).toBe("");
  });
  it("leaves no joiner hanging after the first part of a joined emoji", () => {
    expect(cutText("\u{1f468}\u200d\u{1f469}", 3)).toBe("\u{1f468}");
  });
});
