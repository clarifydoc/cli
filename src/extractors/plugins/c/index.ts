/**
 * The C spec. A function-pointer `copy` of a parameter into a field (`peer->free_fn = fn`) states an `invoke` with
 * `ifFnType` only for a plain typedef name that is no number, no pointer to pointers and no struct the file declares (the
 * corpus showed most of those facts dropped otherwise); `fn` may be typed by a typedef another header declares.
 * `typedef R Name(args)` and `typedef R (*Name)(args)` are `FileAnalysis.functionTypeAliases`, judged over the file's
 * whole include closure. An import binds only what its path names: `#include <league/club.h>` binds the bodies of that
 * header only, never `other/club.c`.
 */
import { conditionalBlocks } from "../shared/preprocessor-branches.js";
import type { ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import type { RegexLangSpec } from "../shared/regex-base.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";
import { extractSqlStringDataSources } from "../shared/sql-string-sources.js";
import { extractCppStringConstants } from "../cpp/index.js";
import { C_CODE, definitionAt, functionPointerParamName } from "../shared/c-family-code.js";
import { markLocalCallables } from "../shared/c-family-callables.js";
import { extractCFamilyValueFlow } from "../shared/c-family-value-flow.js";
import { extractCFamilyLocalTypes } from "../shared/c-family-locals.js";
import { extractCFamilyTypeAliases } from "../shared/c-family-aliases.js";
import { extractCFamilyMacros } from "../shared/c-family-macros.js";
import { applyEffects } from "../shared/member-effects-kit.js";
import { cMemberEffects } from "./member-effects.js";
import { cBlockEnds, dropDeclaredCalls, isOldStyleDefinition, oldStyleParams } from "./old-style-params.js";

function stripCType(raw: string): string {
  return stripTypeModifiers(raw, "c");
}

/** Parse `int x`, `const char *name`, `struct User *u`. The last identifier
 *  token (or the one immediately before `[`) is the param name; everything
 *  before it is the type. */
function parseCParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim().replace(/\/\*.*?\*\//g, "");
  if (!trimmed || trimmed === "void") return null;
  if (trimmed === "...") return { name: "...", type: null, defaultValue: null };
  // Strip trailing array `[N]` / `[]` so we can isolate the name.
  const arrayStripped = trimmed.replace(/\s*\[[^\]]*\]\s*$/, "");
  const m = arrayStripped.match(/^(.+?)([*&\s])\s*([a-zA-Z_]\w*)\s*$/);
  if (!m) {
    return { name: functionPointerParamName(arrayStripped) ?? "_", type: stripCType(arrayStripped), defaultValue: null };
  }
  const typePart = (m[1] + m[2]).trim();
  return { name: m[3]!, type: stripCType(typePart), defaultValue: null };
}

function parseCReturnType(line: string): string | null {
  // `static inline int foo(...)` → return type is everything before the name.
  const m = line.match(/^\s*((?:[\w*&\s]+?))\s+([a-zA-Z_]\w*)\s*\(/);
  if (!m) return null;
  const raw = m[1]!.trim()
    .replace(/^(static|inline|extern|register|auto|const|volatile|restrict)\b\s*/g, "")
    .trim();
  if (!raw || raw === "void") return null;
  return stripCType(raw);
}

export const cSpec: RegexLangSpec = {
  language: "c",
  extensions: [".c"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  conditionalBlocks: (lines) => conditionalBlocks(lines, false),

  functionPatterns: [
    {
      // Match definitions like `RETURN name(args) {` — require an opening brace
      // on the same line so prototypes (`int foo(int);`) are skipped.
      pattern: /^\s*(?!\s)(?!if\b|while\b|for\b|switch\b|do\b|else\b|return\b|case\b|sizeof\b)(?:static\s+|inline\s+|extern\s+|const\s+)*(?:[\w*&\s]+?[*&\s])?([a-zA-Z_]\w*)\s*\([^)]*\)\s*\{/,
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: definitionAt(C_CODE),
    },
    {
      // A definition at file scope whose parameter list wraps onto later lines
      // (`int reply(client *c,` …) or whose `{` opens on the next line: taken
      // when a body follows the closing `)` — a prototype ends with `;`.
      pattern: /^(?!if\b|while\b|for\b|switch\b|do\b|else\b|return\b|case\b|sizeof\b|typedef\b)(?:static\s+|inline\s+|extern\s+|const\s+)*(?:[\w*&\s]+?[*&\s])?([a-zA-Z_]\w*)\s*\((?:[^;]*\)[^;{]*|[^;)]*)$/,
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: definitionAt(C_CODE),
    },
    {
      // An old-style (K&R) head: names alone between the parentheses, or a list that opens on the next line.
      pattern: /^(?!if\b|while\b|for\b|switch\b|do\b|else\b|return\b|case\b|sizeof\b|typedef\b)(?:\w[\w*\s]*?[*\s])?([a-zA-Z_]\w*)\s*\(\s*(?:[a-zA-Z_]\w*\s*[,)/]|\/|$)/,
      isExported: (line) => !/^\s*static\b/.test(line),
      isAsync: () => false,
      accept: isOldStyleDefinition,
    },
  ],
  // The ANTLR reading's function tables (`{ "kickoff", on_kickoff }`) are the file's `<setup>` references.
  topLevelCalls: "parsed",
  blockEnds: cBlockEnds,
  callSourceLines: C_CODE.callSourceLines,

  parseParam: parseCParam,
  extractParams: (lines, i, name) => oldStyleParams(lines, i, name, parseCParam),
  parseReturnType: parseCReturnType,

  /** Struct fields: `Type name;` or `Type *name;` or `Type name[N];`. */
  propertyPatterns: [
    {
      pattern: /^\s+(?:const\s+|volatile\s+)*((?:struct\s+|union\s+|enum\s+)?[\w*&\s]+?)[\s*&]+([a-zA-Z_]\w*)\s*(?:\[[^\]]*\])?\s*;\s*$/,
      build: (m): PropertyInfo | null => {
        const rawType = m[1]!.trim();
        const name = m[2]!;
        if (!rawType || /[(){}]/.test(rawType)) return null;
        return {
          name,
          type: stripCType(rawType),
          visibility: "public",
          isStatic: false,
          isReadonly: false,
        };
      },
    },
  ],

  classPatterns: [
    { pattern: /^\s*(?:typedef\s+)?struct\s+([a-zA-Z_]\w*)\s*\{/, getExtends: () => null },
    { pattern: /^\s*(?:typedef\s+)?union\s+([a-zA-Z_]\w*)\s*\{/, getExtends: () => null },
    { pattern: /^\s*(?:typedef\s+)?enum\s+([a-zA-Z_]\w*)\s*\{/, getExtends: () => null },
  ],

  importPatterns: [
    {
      pattern: /^\s*#\s*include\s*[<"]([^>"]+)[>"]/,
      getSource: (m) => m[1],
      getIncludeStem: (m) => (m[1].split(/[\\/]/).pop() ?? m[1]).replace(/\.[hH](pp)?$/, ""),
    },
  ],

  // Raw SQL in string literals (sqlite3_exec / sqlite3_prepare_v2 and friends).
  extractDataSources: (lines) => extractSqlStringDataSources(lines),
  extractStringConstants: extractCppStringConstants,
  // `struct club *c = club_new();`: the locals a body declares, read as C++'s are.
  markLocalCalls: markLocalCallables,
  extractValueFlow: (lines, analysis) => extractCFamilyValueFlow(lines, analysis, false),
  extractLocalTypes: (body, fn, first) => extractCFamilyLocalTypes(body, fn.params, undefined, undefined, first),
  // `using Ride = Car;`, `typedef struct car car_t;`: core types a receiver declared with the alias by what it names.
  extractTypeAliases: extractCFamilyTypeAliases,
  // `#define for_each_club(c, l) …` outside a function: a call of it links to the definition.
  extractMacros: (lines, analysis) => extractCFamilyMacros(lines, analysis, false),
  // Field writes/reads through typed receivers (and typedef aliases); structs in headers are C++-owned ClassInfo.
  postProcessFunctions: (lines, fns) => {
    for (const fn of fns) {
      dropDeclaredCalls(lines, fn);
      applyEffects(fn, cMemberEffects(lines, fn));
    }
    return fns;
  },
};
