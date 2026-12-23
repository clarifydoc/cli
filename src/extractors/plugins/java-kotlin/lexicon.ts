import type { BraceLexicon } from "../shared/brace-code.js";

const LITERALS = (blockEscapes: boolean): Pick<BraceLexicon, "lineComments" | "strings" | "charLiterals"> => ({
  lineComments: ["//"],
  strings: [
    { open: '"""', close: '"""', escapes: blockEscapes, multiline: true },
    { open: '"', close: '"', escapes: true, multiline: false },
  ],
  charLiterals: true,
});

/** Java's literal forms: text blocks (a backslash escapes), quoted strings, characters; a block comment ends at its first close. */
const JAVA_LEXICON: BraceLexicon = { ...LITERALS(true), blockComment: { open: "/*", close: "*/" } };

/** Kotlin's: raw strings (a backslash is text), and a block comment opened inside a comment needs its own close. */
const KOTLIN_LEXICON: BraceLexicon = { ...LITERALS(false), blockComment: { open: "/*", close: "*/", nests: true } };

/** The literal and comment forms a Java or Kotlin file is read with where a reader works on its text (`blankCode`). */
export const jvmLexicon = (kotlin: boolean): BraceLexicon => (kotlin ? KOTLIN_LEXICON : JAVA_LEXICON);
