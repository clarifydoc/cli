import { describe, expect, it } from "vitest";
import { cutText, parseJson, textFrom, wholeText } from "./cut-text.js";

const HALF = /\p{Cs}/u;

describe("cutText", () => {
  it("never ends on half a character, wherever the cut falls", () => {
    const text = "Club 🏆🏆 wins";
    for (let max = 0; max <= text.length; max++) {
      const cut = cutText(text, max);
      expect(HALF.test(cut), `${max}`).toBe(false);
      expect(text.startsWith(cut)).toBe(true);
      expect(cut.length).toBeGreaterThanOrEqual(max - 1);
      expect(cut.length).toBeLessThanOrEqual(max);
    }
  });

  it("leaves no joiner behind the first part of a joined emoji, and returns a text that fits as it is", () => {
    expect(cutText("ab👩‍🔧", 5)).toBe("ab👩");
    expect(cutText("ab👩‍🔧", 6)).toBe("ab👩");
    expect(cutText("ab👩‍🔧", 7)).toBe("ab👩‍🔧");
    expect(cutText("Kickoff", 4)).toBe("Kick");
    expect(cutText("Kickoff", -1)).toBe("");
  });
});

describe("textFrom", () => {
  it("drops the second half of a character the start stands in, and nothing else", () => {
    expect(textFrom("a🏆b", 1)).toBe("🏆b");
    expect(textFrom("a🏆b", 2)).toBe("b");
    expect(textFrom("a🏆b", 3)).toBe("b");
    expect(textFrom("a🏆b", 0)).toBe("a🏆b");
    expect(textFrom("ab", 5)).toBe("");
  });
});

describe("wholeText", () => {
  it("marks each half that stands alone and keeps the length", () => {
    expect(wholeText("\ud83c cup \udfc6")).toBe("\ufffd cup \ufffd");
    expect(wholeText("\udfc6\ud83c")).toBe("\ufffd\ufffd");
    expect(wholeText("\ud83c🏆")).toBe("\ufffd🏆");
    expect(wholeText("a🏆é中")).toBe("a🏆é中");
  });
});

describe("parseJson", () => {
  it("reads an escape that spells half a character as the replacement mark, in a key and in a value", () => {
    expect(parseJson('{"\\ud83c club":["\\uDFC6","\\ud83c\\u0041"]}')).toEqual({ "\ufffd club": ["\ufffd", "\ufffdA"] });
    expect(parseJson('["\\udfc6\\ud83c","\\ud83c\\ud83c\\udfc6"]')).toEqual(["\ufffd\ufffd", "\ufffd🏆"]);
  });

  it("keeps a whole pair, another escape, and the text of a backslash before `ud83c`", () => {
    for (const json of ['["\\ud83c\\udfc6"]', '["\\\\ud83c"]', '["\\\\\\\\ud83c\\n\\u00e9\\/"]', '{"a":1,"b":[null,true,"é"]}'])
      expect(parseJson(json), json).toEqual(JSON.parse(json));
    expect(parseJson('["\\\\\\ud83c"]')).toEqual(["\\\ufffd"]);
  });

  it("throws what JSON.parse throws, without half a character in the message", () => {
    expect(() => parseJson('{"club":')).toThrow(SyntaxError);
    let message = "";
    try {
      parseJson('{"club": 🏆}');
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe("");
    expect(HALF.test(message)).toBe(false);
  });
});
