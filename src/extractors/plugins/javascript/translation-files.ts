/**
 * Files that carry TypeScript's extension and hold XML. A Qt Linguist translation file (`garage_de.ts`) holds the
 * interface texts of a C++/Qt application and their translations. Read as TypeScript it is one syntax error, and
 * every word before a `(` in a translated text is a call.
 */

/**
 * The head of such a file: the XML declaration, the document type `TS`, or the root element with an attribute, after
 * an optional byte-order mark and blank lines (`\s` matches the mark too). No TypeScript file opens this way: a `<`
 * there starts a type assertion or a list of type parameters, no type starts with `?` or `!`, and after `<TS` no
 * second name is followed by `=`. A bare `<TS>` is an assertion to a type of that name.
 */
const XML_HEAD_RE = /^\s*<(?:\?xml\b|!DOCTYPE\s+TS\b|TS\s+\w+\s*=\s*["'])/;

/**
 * The TypeScript plugin's refusal of a `.ts` file that holds XML; null for any other file.
 *
 * @param rawSource - The whole file; only its first characters are read
 * @param relativePath - Decides that the file is a `.ts`: a `.tsx` may open with an element, a `.vue` with markup
 */
export function translationFilePreprocess(rawSource: string, relativePath: string): { skip: string } | null {
  if (!/\.ts$/i.test(relativePath) || !XML_HEAD_RE.test(rawSource)) return null;
  return { skip: "XML saved as .ts (as Qt translation files are), not TypeScript" };
}
