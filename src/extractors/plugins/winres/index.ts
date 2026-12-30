import type { RegexLangSpec } from "../shared/regex-base.js";
import { winresElements, winresFunctions, winresScreens } from "./read.js";

/**
 * Windows resource script spec. The file holds no code: `read.ts` reads its dialogs and menus, and the spec's hooks hand
 * them on — each as a function (what the call that opens it reaches), as a screen, and its controls as interactive elements.
 */
export const winresSpec: RegexLangSpec = {
  language: "winres",
  extensions: [".rc", ".dlg", ".rc2"],
  lineCommentPrefixes: ["//"],
  functionPatterns: [],
  classPatterns: [],
  importPatterns: [],
  extractImports: () => [],
  postProcessFunctions: (lines) => winresFunctions(lines),
  extractScreens: (lines, filePath) => winresScreens(lines, filePath),
  extractInteractiveElements: (lines) => winresElements(lines),
};
