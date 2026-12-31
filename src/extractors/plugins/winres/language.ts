import type { Token } from "./tokens.js";

/** The primary languages by number, for a script that does not include the names (`LANGUAGE 9, 1`). */
const NUMBERED: ReadonlyMap<number, string> = new Map([
  [1, "Arabic"], [2, "Bulgarian"], [3, "Catalan"], [4, "Chinese"], [5, "Czech"], [6, "Danish"], [7, "German"], [8, "Greek"], [9, "English"],
  [10, "Spanish"], [11, "Finnish"], [12, "French"], [13, "Hebrew"], [14, "Hungarian"], [15, "Icelandic"], [16, "Italian"], [17, "Japanese"],
  [18, "Korean"], [19, "Dutch"], [20, "Norwegian"], [21, "Polish"], [22, "Portuguese"], [24, "Romanian"], [25, "Russian"], [26, "Croatian"],
  [27, "Slovak"], [29, "Swedish"], [30, "Thai"], [31, "Turkish"], [34, "Ukrainian"], [36, "Slovenian"], [42, "Vietnamese"],
]);
/** English is the one language whose number for a country is common in scripts. */
const ENGLISH: ReadonlyMap<number, string> = new Map([[1, "US"], [2, "UK"], [3, "AUS"], [4, "CAN"]]);

const spelled = (words: string): string => words.split("_").map((w) => (w.length <= 3 ? w : w[0]! + w.slice(1).toLowerCase())).join(" ");

/** The language that `LANGUAGE LANG_PORTUGUESE, SUBLANG_PORTUGUESE_BRAZILIAN` states, for a person; null for a neutral one. */
export function languageOf(primary: string, sub: string): string | null {
  const number = /^(?:0x[\da-f]+|\d+)$/i.test(primary) ? Number(primary) : null;
  const name = number === null ? /^LANG_(\w+)$/i.exec(primary)?.[1]?.toUpperCase() : (NUMBERED.get(number)?.toUpperCase() ?? (number === 0 ? "NEUTRAL" : `LANGUAGE_${number}`));
  if (!name || name === "NEUTRAL" || name === "INVARIANT") return null;
  const stated = sub.toUpperCase().replace(/^SUBLANG_/, "");
  const country = /^(?:0X[\dA-F]+|\d+)$/.test(stated)
    ? (name === "ENGLISH" ? ENGLISH.get(Number(sub)) : undefined)
    : stated === name ? "" : stated.startsWith(`${name}_`) ? stated.slice(name.length + 1) : stated;
  const language = name[0]! + spelled(name).slice(1).toLowerCase();
  return country && !/^(?:DEFAULT|NEUTRAL|SYS_DEFAULT)$/.test(country) ? `${language} (${spelled(country)})` : language;
}

/** The language a `LANGUAGE` statement at `i` states, and the index after it; undefined where none stands there. */
export function statedAt(tokens: readonly Token[], i: number): { language: string | null; end: number } | undefined {
  const [word, primary, comma, sub] = [tokens[i], tokens[i + 1], tokens[i + 2], tokens[i + 3]];
  if (word?.kind !== "word" || !word.first || !/^LANGUAGE$/i.test(word.text) || !primary || comma?.text !== "," || !sub) return undefined;
  return { language: languageOf(primary.text, sub.text), end: i + 4 };
}

/** The copy a person reads first of dialogs kept once per language: one of no language, else the English one, else the first. */
export function mainCopy<T extends { screen: { language?: string }; analysis: { filePath: string } }>(copies: readonly T[]): T {
  const rank = ({ screen }: T): number => {
    if (!screen.language) return 0;
    if (/^English(?: \(US\))?$/.test(screen.language)) return 1;
    return screen.language.startsWith("English") ? 2 : 3;
  };
  return [...copies].sort((a, b) => rank(a) - rank(b) || (a.analysis.filePath < b.analysis.filePath ? -1 : 1))[0]!;
}
