import type { Language } from "../../../types/analysis.js";
import type { PreprocessOutcome } from "../../../types/language-plugin.js";
import { joinAlternateHeaders } from "./alternate-headers.js";

/** Whether a node is a compiler directive: `{$IFDEF X}`, or `(*$IFDEF X*)`, which the grammar reads as a comment. */
export function isCompilerDirective(node: { type: string; text: string }): boolean {
  return node.type === "pp" || (node.type === "comment" && node.text.startsWith("(*$"));
}

const ROUTINE_DIRECTIVE = "inline|overload|stdcall|cdecl|register|safecall|pascal|static|virtual|override|reintroduce|abstract|final|deprecated|platform|assembler|dynamic|experimental|unsafe";

/**
 * A conditional-compilation group that wraps nothing but routine directives
 * after a header — `function Size(…): Integer; {$IFDEF SUPPORTS_INLINE}inline;{$ENDIF}` —
 * which the grammar cannot place between a header and its body: the rest of
 * the unit becomes one parse error and its routines are lost.
 */
const DIRECTIVE_GROUP = new RegExp(
  `\\{\\$IF(?:N?DEF|OPT)?\\b[^}]*\\}(\\s*(?:(?:${ROUTINE_DIRECTIVE})\\s*;\\s*)+)\\{\\$(?:ENDIF|IFEND)\\b[^}]*\\}`,
  "gi",
);

/**
 * A one-line `{$IFDEF X} A {$ELSE} B {$ENDIF}` inside a declaration or an
 * expression (`CPUX = {$IFDEF CPUX64}CPUX64{$ELSE}CPUX32{$ENDIF};`): both
 * branches side by side are no Pascal at all, so the first one is kept.
 */
const ONE_LINE_ELSE = /\{\$IF(?:N?DEF|OPT)?\b[^}\n]*\}([^{\n]*)(\{\$ELSE\}[^{\n]*\{\$(?:ENDIF|IFEND)\b[^}\n]*\})/gi;

/**
 * A group holding nothing but string literals — a unit that refuses to
 * compile for a platform it does not support (`{$IFNDEF MSWINDOWS}
 * 'This unit needs Windows.' {$ENDIF}`): the strings are no declaration or
 * statement, so the whole group is blanked.
 */
const STRINGS_ONLY_GROUP = /\{\$IF(?:N?DEF|OPT)?\b[^}]*\}(?:\s*'(?:[^'\n]|'')*'(?!'))+\s*\{\$(?:ENDIF|IFEND)\b[^}]*\}/gi;

/**
 * A group right after a routine's header wrapping its declaration sections —
 * `function F(s: string): string;` ⏎ `{$IFDEF MSWINDOWS} var i: Integer; {$ENDIF}`
 * ⏎ `begin` — which the grammar cannot place there either: the two directives
 * are blanked and the declarations kept.
 */
const DECLARATIONS_GROUP = new RegExp(
  `((?:class\\s+)?(?:function|procedure|constructor|destructor)\\s+[\\w.]+\\s*(?:\\([^)]*\\)\\s*)?(?::\\s*[\\w.<>,]+(?:[^\\S\\r\\n]+[\\w.<>,]+)*\\s*)?;(?:\\s*(?:${ROUTINE_DIRECTIVE})\\s*;)*\\s*)` +
    `(\\{\\$IF(?:N?DEF|OPT)?\\b[^}]*\\})(\\s*(?:var|const|type|label)\\b(?:(?!\\{\\$|\\bbegin\\b)[\\s\\S])*?)(\\{\\$(?:ENDIF|IFEND)\\b[^}]*\\})`,
  "gi",
);

/**
 * A multi-line group with an `{$ELSE}` branch (`{$IFDEF UNICODE} begin … end; {$ELSE} while … do … {$ENDIF}`):
 * both branches side by side are often no Pascal — two statements in one
 * `case` arm, two headers for one type — so the first branch is kept and
 * the `{$ELSE}` branch blanked. Innermost groups first (no directive inside).
 */
const ELSE_GROUP = /\{\$IF(?:N?DEF|OPT)?\b[^}]*\}((?:(?!\{\$)[\s\S])*?)(\{\$ELSE\}(?:(?!\{\$)[\s\S])*?)(\{\$(?:ENDIF|IFEND)\b[^}]*\})/gi;

const blank = (s: string): string => s.replace(/[^\n]/g, " ");

/**
 * `source` with one branch of each `{$ELSE}` group kept: the first, in round `elseRound` the other. Nested groups resolve from
 * the inside out, one level a round: an outer group sees no directive once its inner one is blanked.
 */
function resolveElseGroups(source: string, elseRound?: number): { text: string; rounds: number } {
  let text = source;
  for (let round = 0; round < 4; round++) {
    ELSE_GROUP.lastIndex = 0;
    const next = text.replace(ELSE_GROUP, (m, first: string, second: string, close: string) => {
      const open = blank(m.slice(0, m.length - first.length - second.length - close.length));
      if (round !== elseRound) return open + first + blank(second) + blank(close);
      const directive = second.indexOf("}") + 1;
      return open + blank(first) + blank(second.slice(0, directive)) + second.slice(directive) + blank(close);
    });
    if (next === text) return { text, rounds: round };
    text = next;
  }
  return { text, rounds: 4 };
}

/**
 * Blank such a group's two directives, keeping the directives they guard
 * (`inline;` is a valid routine directive whether the symbol is defined or
 * not), a one-line group's `{$ELSE}` branch and a strings-only group. Every
 * other character, line and column stays where it was. Null when the file has none.
 *
 * Conditional compilation, the meta's `preprocess`: a `{$IFDEF …}` group that wraps nothing but routine directives
 * after a header (`function Size(…): Integer; {$IFDEF SUPPORTS_INLINE}inline;{$ENDIF}`) cannot be placed by the
 * grammar between a header and its body — the rest of the unit would become one parse error and its routines would
 * be lost — so such groups are rewritten before parsing; so are a one-line `{$IFDEF X} A {$ELSE} B {$ENDIF}`
 * inside a declaration or expression (the first branch is kept), a group holding only string literals (a unit that
 * refuses to compile for an unsupported platform: blanked) and a group right after a routine header wrapping its
 * `var`/`const`/`type`/`label` sections (the directives are blanked, the declarations kept). A routine header the blanked
 * branch writes otherwise is joined to the one read (`joinAlternateHeaders`). A reader that cuts
 * text before matching (Pascal's comment stripper) states a column only when the line's text before it is
 * unchanged.
 */
export function pascalDirectivePreprocess(rawSource: string, relativePath: string): PreprocessOutcome | null {
  if (!/\.(?:pas|pp|dpr|dpk|lpr|inc)$/i.test(relativePath) || !rawSource.includes("{$")) return null;
  DIRECTIVE_GROUP.lastIndex = 0;
  ONE_LINE_ELSE.lastIndex = 0;
  STRINGS_ONLY_GROUP.lastIndex = 0;
  DECLARATIONS_GROUP.lastIndex = 0;
  ELSE_GROUP.lastIndex = 0;
  if (!DIRECTIVE_GROUP.test(rawSource) && !ONE_LINE_ELSE.test(rawSource) && !STRINGS_ONLY_GROUP.test(rawSource) && !DECLARATIONS_GROUP.test(rawSource) && !ELSE_GROUP.test(rawSource)) return null;
  const { text: unnested, rounds } = resolveElseGroups(rawSource);
  const sourceText = unnested
    .replace(STRINGS_ONLY_GROUP, blank)
    .replace(DECLARATIONS_GROUP, (_m, header: string, open: string, decls: string, close: string) => header + blank(open) + decls + blank(close))
    .replace(DIRECTIVE_GROUP, (m, kept: string) => {
      const open = m.indexOf("}") + 1;
      return blank(m.slice(0, open)) + kept + blank(m.slice(open + kept.length));
    })
    .replace(ONE_LINE_ELSE, (m, kept: string, rest: string) => blank(m.slice(0, m.length - kept.length - rest.length)) + kept + blank(rest));
  return {
    sourceText,
    language: "pascal" as Language,
    ...(rounds > 0 ? {
      postExtract: (analysis) => joinAlternateHeaders(analysis, unnested, Array.from({ length: rounds }, (_, round) => resolveElseGroups(rawSource, round).text)),
    } : {}),
  };
}
