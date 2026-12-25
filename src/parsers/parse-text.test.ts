/**
 * The pieces a text reaches a tree-sitter parser in. A character outside the basic plane is two UTF-16 units, and the
 * runtime takes at most `PIECE_UNITS` of them a call: cut between the two, the lexer reads two characters that are no
 * letter, and a correct file gets a syntax error for the length of a comment above. Such characters stand here as escapes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Parser, type Tree } from "web-tree-sitter";
import { analyzeEach } from "../core/scan-testkit.js";
import { ensureLanguagesLoaded } from "../extractors/registry.js";
import type { Language } from "../types/analysis.js";
import { loadSwiftReader } from "../extractors/plugins/swift/tree-sitter.js";
import { getGrammarParser } from "./parser-manager.js";
import { PIECE_UNITS as UNITS, callStackTop, parseText, textPiece } from "./parse-text.js";

/** A letter and a picture of two units each. */
const X = "\u{1D4B3}";
const CAR = "\u{1F697}";
const FIRST_HALF = X[0]!;
const SECOND_HALF = X[1]!;

/** `code` behind the comment lines it takes for its first character of two units to start at offset `at`. */
function placed(comment: string, code: string, at: number): string {
  const line = (units: number) => `${comment}${"x".repeat(units - comment.length - 1)}\n`;
  const fill = at - code.search(/[\u{10000}-\u{10ffff}]/u);
  // Lines of 80 units, the last one 80 to 159: a line of thousands would read as minified code.
  const lines = Math.floor(fill / 80) - 1;
  const text = line(80).repeat(lines) + line(fill - lines * 80) + code;
  expect(text.codePointAt(at)).toBeGreaterThan(0xffff);
  return text;
}

/** The pieces a reader gets that asks on where the last one ended. */
function piecesOf(text: string, from = 0): string[] {
  const pieces: string[] = [];
  for (let at = from; at < text.length; at += pieces.at(-1)!.length) {
    const piece = textPiece(text, at);
    expect(piece).not.toBe("");
    pieces.push(piece);
  }
  return pieces;
}

describe("textPiece", () => {
  it("is what the runtime would take, one unit less where that would cut a pair", () => {
    for (let at = UNITS - 3; at <= UNITS + 2; at++) {
      const text = `${"x".repeat(at)}${X}${"y".repeat(UNITS * 2)}`;
      const lengths = piecesOf(text).map((p) => p.length);
      expect([at, lengths[0]]).toEqual([at, at === UNITS - 1 ? UNITS - 1 : UNITS]);
      expect(piecesOf(text).join("")).toBe(text);
    }
  });

  it("cuts no pair of a text made of them, from either half", () => {
    const text = X.repeat(UNITS * 2);
    for (const from of [0, 1, 2, UNITS - 1, UNITS]) {
      const pieces = piecesOf(text, from);
      expect(pieces.join("")).toBe(text.slice(from));
      // A piece asked for between two halves starts with the second; every later one starts whole.
      expect(pieces.slice(1).filter((p) => p.codePointAt(0)! <= 0xffff)).toEqual([]);
    }
  });

  it("leaves a half without its partner where it stands", () => {
    const filler = "x".repeat(UNITS - 1);
    for (const next of ["y", FIRST_HALF, "\n"]) expect(textPiece(`${filler}${FIRST_HALF}${next}`, 0)).toBe(filler + FIRST_HALF);
    expect(textPiece(`${filler}${SECOND_HALF}${SECOND_HALF}`, 0)).toBe(filler + SECOND_HALF);
    // The text ends in a first half, on the end of a piece.
    expect(piecesOf(`${filler}${FIRST_HALF}`)).toEqual([filler + FIRST_HALF]);
    expect(piecesOf(FIRST_HALF)).toEqual([FIRST_HALF]);
  });

  it("ends with the rest of the text, and gives nothing past it", () => {
    expect(textPiece("club", 0)).toBe("club");
    expect(textPiece("club", 3)).toBe("b");
    expect(textPiece("club", 4)).toBe("");
    expect(textPiece("club", 9)).toBe("");
    expect(textPiece("", 0)).toBe("");
    expect(textPiece(`${"x".repeat(UNITS - 2)}${X}`, 0)).toHaveLength(UNITS);
  });
});

/** One valid text per grammar with a character of two units, where cutting it is a syntax error. */
const SHAPES: Array<{ grammar: string; comment: string; what: string; code: (letters: string) => string; whole: string }> = [
  { grammar: "python", comment: "#", what: "a name", code: (x) => `club${x} = 1\n`, whole: `club${X}` },
  { grammar: "csharp", comment: "//", what: "a name", code: (x) => `class Club { int v${x} = 1; }\n`, whole: `v${X}` },
  { grammar: "csharp", comment: "//", what: "a character literal", code: () => `class Club { char badge = '${CAR}'; }\n`, whole: CAR },
  { grammar: "rust", comment: "//", what: "a name", code: (x) => `fn kick() { let v${x} = 1; }\n`, whole: `v${X}` },
  { grammar: "rust", comment: "//", what: "a character literal", code: () => `fn badge() { let c = '${CAR}'; }\n`, whole: `'${CAR}'` },
  { grammar: "swift", comment: "//", what: "a name", code: (x) => `let v${x} = 1\n`, whole: `v${X}` },
  { grammar: "go", comment: "//", what: "a name", code: (x) => `func kick${x}() {}\n`, whole: `kick${X}` },
  { grammar: "typescript", comment: "//", what: "a name after `in`", code: (x) => `let w = b\nin${x} = 3\n`, whole: `in${X}` },
];

/** Type, span and error flags of every node: two trees with one list are the same tree. */
function nodesOf(tree: Tree | null): string[] {
  const nodes: string[] = [];
  const cursor = tree!.walk();
  for (let down = true; ; ) {
    if (down) {
      const n = cursor.currentNode;
      nodes.push(`${n.type} ${n.startIndex}-${n.endIndex}${n.isError ? " error" : ""}${n.isMissing ? " missing" : ""}`);
      if (cursor.gotoFirstChild()) continue;
    }
    if (cursor.gotoNextSibling()) down = true;
    else if (cursor.gotoParent()) down = false;
    else break;
  }
  cursor.delete();
  tree!.delete();
  return nodes;
}

describe("parseText", () => {
  const parsers = new Map<string, Parser>();
  beforeAll(async () => {
    await ensureLanguagesLoaded(["python", "csharp", "rust", "swift", "go", "typescript"]);
    for (const { grammar } of SHAPES) parsers.set(grammar, await getGrammarParser(grammar));
  });

  for (const { grammar, comment, what, code, whole } of SHAPES) {
    describe(`${grammar}, ${what}`, () => {
      it("is read whole on the end of the first and of the second piece", () => {
        const parser = parsers.get(grammar)!;
        for (const at of [UNITS - 1, UNITS * 2 - 1]) {
          const text = placed(comment, code(X), at);
          // The shape is one the runtime's own pieces break: without this the test would prove nothing.
          expect(parser.parse(text)!.rootNode.hasError).toBe(true);
          const tree = parseText(parser, text)!;
          expect(tree.rootNode.hasError).toBe(false);
          expect(tree.rootNode.descendantForIndex(at)!.text).toBe(whole);
          tree.delete();
        }
      });

      it("keeps its tree beside the end of a piece", () => {
        const parser = parsers.get(grammar)!;
        for (const at of [UNITS - 2, UNITS, UNITS * 2 - 2, UNITS * 2]) {
          const text = placed(comment, code(X), at);
          expect(nodesOf(parseText(parser, text))).toEqual(nodesOf(parser.parse(text)));
        }
      });
    });
  }

  for (const { grammar, comment, code } of SHAPES.filter((shape) => shape.what === "a name")) {
    it(`${grammar}, names are read whole wherever the lexer has a piece start`, () => {
      const parser = parsers.get(grammar)!;
      const broken = (tree: Tree | null) => {
        const { hasError } = tree!.rootNode;
        tree!.delete();
        return hasError;
      };
      // Long names of nothing but such letters over many pieces, at both parities: the runtime's own pieces cut some.
      const texts = ["", " "].map((shift) => `${comment}${shift}\n${code(X.repeat(40)).repeat(700)}`);
      expect(texts.map((text) => broken(parser.parse(text)))).toContain(true);
      expect(texts.map((text) => broken(parseText(parser, text)))).toEqual([false, false]);
    });
  }

  it("reads every other text as the runtime does given the string", () => {
    const parser = parsers.get("typescript")!;
    const line = "export function kick(club: Club): number { return club.goals + 1 }\n";
    const end = UNITS - 1;
    const texts = {
      "a string over the end of a piece": placed("//", `const badge = "a${CAR}b"\n`, end),
      "a comment over the end of a piece": placed("//", `// a ${CAR} b\nconst badge = 1\n`, end),
      "letters of one unit": "const \u00e9quipe = \"\u65e5\u672c\"\n".repeat(900),
      "plain ASCII": line.repeat(900),
      "a syntax error": `${line.repeat(200)}function ( { kick = ;\n${line.repeat(200)}`,
      "a first half alone": `//${"x".repeat(UNITS - 3)}${FIRST_HALF}x\n${line}`,
      "a second half alone": `//${"x".repeat(UNITS - 3)}${SECOND_HALF}x\n${line}`,
      "a first half as the last unit": `//${"x".repeat(UNITS - 3)}${FIRST_HALF}`,
      "a text as long as one piece": `//${"x".repeat(UNITS - 2)}`,
      "nothing": "",
    };
    for (const [what, text] of Object.entries(texts)) {
      expect({ what, nodes: nodesOf(parseText(parser, text)) }).toEqual({ what, nodes: nodesOf(parser.parse(text)) });
    }
  });
});

describe("parseText after a text its grammar throws on", () => {
  /** A heredoc word of 256 characters (Ruby), strings open in one another past the scanner's limit (Kotlin): both fail a check of the scanner. */
  const THROWS: Partial<Record<Language, string>> = {
    ruby: `train = <<~${"K".repeat(256)}\n  drill\n${"K".repeat(256)}\n`,
    kotlin: `val train = ${'"${'.repeat(1_100)}1\n`,
  };
  const CODE: Partial<Record<Language, string>> = {
    ruby: "class Club\n  def kick(ball)\n    pass(ball)\n  end\nend\n",
    kotlin: "class Club {\n  fun kick(ball: Int): Int { return pass(ball, 1) }\n}\n",
    python: "def kick(ball):\n    if ball:\n        return pass_(ball, [1, 2])\n",
    typescript: "export function kick(ball: number): string { return `${ball}` }\n",
    csharp: 'class Club { string Kick(int ball) { return $"{ball}"; } }\n',
    php: "<?php\nfunction kick($ball) { return <<<KIT\n  $ball\n  KIT; }\n",
    java: "class Club { int kick(int ball) { return pass(ball, 1); } }\n",
    bash: 'kick() {\n  cat <<KIT\n$1\nKIT\n}\n',
  };
  const parsers = new Map<string, Parser>();
  beforeAll(async () => {
    const languages = Object.keys(CODE) as Language[];
    await ensureLanguagesLoaded(languages);
    for (const language of languages) parsers.set(language, await getGrammarParser(language));
  });
  const fresh = (parser: Parser): Parser => {
    const made = new Parser();
    made.setLanguage(parser.language!);
    return made;
  };
  /** The nodes of `code` read by the shared parser, and by one that has read nothing yet. */
  const both = (language: string): [string[], string[]] => {
    const code = CODE[language as Language]!;
    const made = fresh(parsers.get(language)!);
    try {
      return [nodesOf(parseText(parsers.get(language)!, code)), nodesOf(parseText(made, code))];
    } finally {
      made.delete();
    }
  };

  it.each(Object.keys(THROWS))("%s reads the next text as a new parser does", (language) => {
    const parser = parsers.get(language)!;
    const before = parseText(parser, CODE[language as Language]!)!;
    const top = callStackTop();
    expect(top).toBeGreaterThan(0);
    expect(() => parseText(parser, THROWS[language as Language]!)).toThrow();
    // Every grammar works on this one stack: were a part of it lost with each such text, none could read anything in the end.
    expect(callStackTop()).toBe(top);
    const [shared, made] = both(language);
    expect(shared).toEqual(made);
    // A tree read before is untouched.
    expect(nodesOf(before)).toEqual(made);
    for (const other of parsers.keys()) expect(both(other)[0]).toEqual(both(other)[1]);
  });

  it.each(Object.keys(CODE))("%s goes on after a text that cannot be read to its end, and hands the error on", (language) => {
    const parser = parsers.get(language)!;
    const top = callStackTop();
    const failure = new Error("the text ends here");
    const text = CODE[language as Language]!.repeat(300);
    const broken = {
      codePointAt: (at: number) => text.codePointAt(at),
      slice: (start: number, end: number) => {
        if (start > UNITS) throw failure;
        return text.slice(start, end);
      },
    } as unknown as string;
    let thrown: unknown;
    try {
      parseText(parser, broken);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(failure);
    expect(callStackTop()).toBe(top);
    const [shared, made] = both(language);
    expect(shared).toEqual(made);
  });

  it("keeps the findings of a correct Ruby file, whichever of the two is read first", async () => {
    const controller = (lines: string) => `class ClubsController < ApplicationController\n  def train\n    ${lines}\n  end\nend\n`;
    const good = controller('system("train " + params[:drill])');
    const bad = controller(`system("train " + params[:drill])\n    ${THROWS.ruby!.trimEnd()}`);
    const found = async (files: Record<string, string>) =>
      Object.fromEntries((await analyzeEach(files, { language: "ruby" })).map((f) => [f.filePath, (f.securityIssues ?? []).filter((i) => i.message.startsWith("Request input")).map((i) => `${i.line} ${i.category}`)]));
    const alone = (await found({ "good.rb": good }))["good.rb"];
    expect(alone).toHaveLength(1);
    expect((await found({ "bad.rb": bad, "good.rb": good }))["good.rb"]).toEqual(alone);
    expect((await found({ "good.rb": good, "bad.rb": bad }))["good.rb"]).toEqual(alone);
  });
});

describe("a character over the end of a piece, through the readers", () => {
  it("reads two files alike that differ by one letter of a comment", async () => {
    const kick = `def kick(v${X}):\n    return v${X}\n`;
    const files = { "over.py": placed("#", kick, UNITS - 1), "beside.py": placed("#", kick, UNITS) };
    for (const file of await analyzeEach(files, { language: "python" })) {
      expect(file.parseErrors).toBeUndefined();
      expect(file.functions.map((f) => [f.name, f.params.map((p) => p.name)])).toEqual([["kick", [`v${X}`]]]);
    }
  });

  it("keeps the taint findings of a language read another way", async () => {
    const handler = `package club

import (
	"os/exec"

	"github.com/gin-gonic/gin"
)

var badge${X} = 1

func Train(c *gin.Context) {
	exec.Command("sh", "-c", "train "+c.Query("drill")).Run()
}
`;
    const files = { "over.go": placed("//", handler, UNITS - 1), "beside.go": placed("//", handler, UNITS) };
    const found = (await analyzeEach(files, { language: "go" })).map((file) =>
      (file.securityIssues ?? []).filter((i) => i.message.startsWith("Request input")).map((i) => `${i.line} ${i.category}`),
    );
    expect(found[1]).toHaveLength(1);
    expect(found[0]).toEqual(found[1]);
  });

  it("reaches a front end's grammar whole, in the text and in the text respelled for it", async () => {
    const read = await loadSwiftReader();
    const calls = (source: string) => {
      const { functions, syntaxErrors } = read(source);
      return [syntaxErrors, functions.flatMap((f) => f.calls.map((c) => c.name))];
    };
    const plain = `let badge${X} = 1\nfunc train() {\n    pick(1)\n}\n`;
    // The grammar refuses `()` as a value: the text is parsed again with it written another way.
    const respelled = `let badge${X} = 1\nfunc train() {\n    done(.success(()))\n    pick(1)\n}\n`;
    expect(calls(placed("//", plain, UNITS - 1))).toEqual([0, ["pick"]]);
    expect(calls(placed("//", respelled, UNITS - 1))).toEqual([0, ["done", "pick"]]);
  });
});
