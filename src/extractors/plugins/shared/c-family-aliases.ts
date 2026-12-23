import type { TypeAliasInfo } from "../../../types/analysis.js";
import { blankCFamilyLine } from "./regex-base.js";
import { stripTypeArguments } from "./path-utils.js";

/** `using Ride = Car;`, `using CarPtr = std::shared_ptr<Car>;` (not a `using namespace` or `using a::b;`). */
const USING_ALIAS = /^\s*using\s+([A-Za-z_]\w*)\s*(?:\[\[[^\]]*\]\]\s*)?=\s*(?:typename\s+)?([^;{}]+);/;
/** `typedef Car Motor;`, `typedef struct car car_t;`, `typedef const Car* CarRef;` — one declarator, no function pointer. */
const TYPEDEF = /^\s*typedef\s+((?:(?:const|volatile|struct|class|union|enum|typename)\s+)*[A-Za-z_][\w:]*(?:\s*<[^;{}()]*>)?(?:\s*::\s*[A-Za-z_]\w*)*(?:\s*(?:const\b|[*&]))*)\s*([A-Za-z_]\w*)\s*;/;
/**
 * An object-like `#define` whose whole body is a type: `#define BOOTPTR Boot*`, `#define Ride const Car&`. Function-like
 * macros (`#define PTR(T) T*`) and bodies that are no type (a number, a call, two words that are no qualifier) do not match.
 * A body of one bare name (`#define fseek _fseeki64`, `#define PATH_MAX _MAX_PATH`) renames a function or a constant as
 * often as a type, so it is a type only where it is spelled as one (`typeMacroBody`).
 */
const TYPE_MACRO = /^\s*#\s*define\s+([A-Za-z_]\w*)[ \t]+((?:(?:const|volatile|struct|class|union|enum|unsigned|signed|long|short)\s+)*[A-Za-z_][\w:]*(?:\s*<[^;{}()]*>)?(?:\s*::\s*[A-Za-z_]\w*)*(?:\s*(?:const\b|[*&]))*)\s*$/;
/** Whether a macro body that matched `TYPE_MACRO` is spelled as a type: a pointer, a reference, a scope, template arguments, a qualifier or only arithmetic keywords (`unsigned char`). */
function typeMacroBody(body: string): boolean {
  // A qualifier alone (`#define MUTABLE const`) names no type.
  if (/^(?:(?:const|volatile|struct|class|union|enum)\s*)+$/.test(body)) return false;
  if (/[*&<:]/.test(body) || /^(?:const|volatile|struct|class|union|enum)\b/.test(body)) return true;
  return body.split(/\s+/).every((w) => /^(?:int|signed|unsigned|short|long|char|float|double|bool)$/.test(w));
}
/** An object-like `#define` whose body is one bare name: `#define TRUNK Boot`, `#define fseek _fseeki64`. */
const RENAMING_MACRO = /^\s*#\s*define\s+([A-Za-z_]\w*)[ \t]+[A-Za-z_]\w*[ \t]*(?:\/\/.*|\/\*.*)?$/;
/**
 * The names of the object-like macros whose body is one bare name. Such a macro stands for a type as often as for a
 * function or a constant, so it is no `typeAliases` entry, but a variable declared with its name is of unknown type
 * (`FileAnalysis.renamingMacros`).
 */
export function extractCFamilyRenamingMacros(lines: readonly string[]): string[] {
  const names = new Set<string>();
  for (const line of lines) {
    if (line.length > 4 && line.includes("define")) {
      const m = RENAMING_MACRO.exec(line);
      if (m) names.add(m[1]!);
    }
  }
  return [...names];
}
/** `using Roster =` ending its line: the aliased type is written on the lines below. */
const MULTI_LINE_USING = /^\s*using\s+[A-Za-z_]\w*\s*(?:\[\[[^\]]*\]\]\s*)?=[^;{}]*$/;
/** How many lines below a `MULTI_LINE_USING` head its type may take. */
const MULTI_LINE_USING_SPAN = 4;
/** `namespace lib = home;`, `namespace util = league::util;` — a namespace alias, not a type. */
const NAMESPACE_ALIAS = /^\s*namespace\s+([A-Za-z_]\w*)\s*=\s*((?:::\s*)?[A-Za-z_]\w*(?:\s*::\s*[A-Za-z_]\w*)*)\s*;/;
/** A class head: `class Car {`, `struct CLUB_API Car : public Base`, `typedef struct car {` — its name, if any. */
const CLASS_HEAD = /^\s*(?:template\s*<[^>]*>\s*)?(typedef\s+)?(?:class|struct|union)\s+(?:[A-Z][A-Z0-9_]+\s+)?([A-Za-z_]\w*)?(?![\w:]*\s*;)/;
// The scan reads each line with its string literals blanked, so the language name of `extern "C" {` is spaces by then.
const NAMESPACE_HEAD = /^\s*(?:inline\s+)?namespace\b|^\s*extern\s+"(?:C(?:\+\+)?|\s*)"\s*\{?\s*$/;

/**
 * A pointer or reference alias stands for what it points at: `using ClubRef = Club*;` types `ClubRef c; c->Play()`
 * by `Club`, as `Club* c` is typed. One level only — `Club**` and a pointer to an array stay as written, untyped.
 */
function pointeeOf(type: string): string {
  const m = /^((?:(?:const|volatile)\s+)*[A-Za-z_][\w:]*(?:\s*<.*>)?(?:\s*::\s*[A-Za-z_]\w*)*)\s*(?:(?:const|volatile)\s*)*(?:\*|&&?)\s*(?:(?:const|volatile)\s*)*$/.exec(type);
  if (!m || /[*&]/.test(stripTypeArguments(m[1]!))) return type;
  return m[1]!.replace(/^(?:(?:const|volatile)\s+)+/, "");
}

/** An alias's type as `TypeAliasInfo` states it: what a pointer or reference is of, with the whole type beside it. */
function aliasedType(type: string): Pick<TypeAliasInfo, "type" | "written"> {
  const pointee = pointeeOf(type);
  return pointee === type ? { type } : { type: pointee, written: type };
}

/** A class whose whole body is on one line: `struct Garage { typedef Boot* Shelf; void tidy(Shelf); };` (its name, its body without nested braces). */
const ONE_LINE_CLASS = /^\s*(?:template\s*<[^>]*>\s*)?(?:class|struct|union)\s+(?:[A-Z][A-Z0-9_]+\s+)?([A-Za-z_]\w*)\s*(?::[^{};]*)?\{([^{}]*)\}/;

/** The name an alias gets inside the classes `classPath` names (`Garage::Shelf`); null inside an anonymous one. */
function scoped(classPath: readonly string[], name: string): string | null {
  return classPath.some((n) => !n) ? null : [...classPath, name].join("::");
}

/** The alias one statement declares (`using` / `typedef` / `namespace x = y;`), added to `out`. */
function readAliasStatement(line: string, classPath: readonly string[], lineNo: number, out: TypeAliasInfo[]): void {
  const using = /^\s*template\b/.test(line) ? null : USING_ALIAS.exec(line);
  const typedef = using ? null : TYPEDEF.exec(line);
  const nsAlias = using || typedef ? null : NAMESPACE_ALIAS.exec(line);
  const alias = using ? { name: using[1]!, type: using[2]! } : typedef ? { name: typedef[2]!, type: typedef[1]! }
    : nsAlias ? { name: nsAlias[1]!, type: nsAlias[2]!.replace(/\s+/g, "") } : null;
  if (!alias) return;
  const stated = nsAlias ? { type: alias.type } : aliasedType(alias.type.replace(/\b(?:struct|class|union|enum|typename)\s+/g, "").replace(/\s+/g, " ").trim());
  const name = scoped(classPath, alias.name);
  if (name && stated.type && stated.type !== alias.name) out.push({ name, ...stated, line: lineNo });
}

interface Scope {
  kind: "namespace" | "class" | "block";
  /** A class's name (empty for an anonymous one). */
  name: string;
  /** `typedef struct car { … } car_t;`: the struct whose closing line names the alias. */
  typedefOf?: string;
}

/**
 * The type aliases a C or C++ file declares outside function bodies, the aliased type as written (core normalizes
 * it and unwraps the language's wrappers, so `std::shared_ptr<Car>` stands for `Car`):
 *
 *   using Ride = Car;                    → Ride  = Car
 *   typedef Car Motor;                   → Motor = Car
 *   using CarPtr = std::shared_ptr<Car>; → CarPtr = std::shared_ptr<Car>
 *   typedef struct car car_t;            → car_t = car
 *   typedef struct car { … } car_t;      → car_t = car
 *   namespace lib = home;                 → lib   = home  (namespace alias; the linker rewrites `lib::Twin`)
 *
 * One declared inside a class is named by the class's path (`Garage::Ptr`), as a nested class is. A template
 * alias, a function-pointer typedef and an anonymous struct's typedef are left out.
 */
export function extractCFamilyTypeAliases(lines: readonly string[]): TypeAliasInfo[] {
  const out: TypeAliasInfo[] = [];
  if (!lines.some((l) => /\b(?:using|typedef|namespace|define)\b/.test(l))) return out;
  const stack: Scope[] = [];
  let pending: Scope | null = null;
  let comment = false;
  let previous = "";
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]!;
    if (comment) {
      const end = line.indexOf("*/");
      if (end < 0) continue;
      line = " ".repeat(end + 2) + line.slice(end + 2);
      comment = false;
    }
    line = blankCFamilyLine(line);
    const open = line.indexOf("/*");
    if (open >= 0) { line = line.slice(0, open); comment = true; }
    if (/^\s*#/.test(line)) {
      // A type macro at file level (or inside a namespace or class) is an alias for what its body names.
      const macro = stack.every((s) => s.kind !== "block") ? TYPE_MACRO.exec(line) : null;
      if (macro && typeMacroBody(macro[2]!) && !/\\$/.test(lines[i]!)) {
        const stated = aliasedType(macro[2]!.replace(/\b(?:struct|class|union|enum)\s+/g, "").replace(/\s+/g, " ").trim());
        if (stated.type !== macro[1]) out.push({ name: macro[1]!, ...stated, line: i + 1 });
      }
      continue;
    }

    const outsideBodies = stack.every((s) => s.kind !== "block");
    // A template head still waiting for its declaration: a one-line `template <class T> void f(T v) { … }` is whole.
    if (outsideBodies && !/^\s*template\b[^;{}]*$/.test(previous)) {
      const classPath = stack.filter((s) => s.kind === "class").map((s) => s.name);
      readAliasStatement(line, classPath, i + 1, out);
      // `using Roster =` with its type on the lines below (a few at most), read as one statement.
      if (MULTI_LINE_USING.test(line)) {
        let joined = line;
        for (let k = i + 1; k < lines.length && k <= i + MULTI_LINE_USING_SPAN && !joined.includes(";"); k++) joined += ` ${blankCFamilyLine(lines[k]!).replace(/\/\/.*$/, "")}`;
        if (/[{}]/.test(joined.slice(0, joined.indexOf(";") + 1))) joined = "";
        if (joined.includes(";")) readAliasStatement(joined.slice(0, joined.indexOf(";") + 1), classPath, i + 1, out);
      }
      // `typedef struct car { int speed; } car_t;` on one line.
      const whole = /^\s*typedef\s+(?:struct|union)\s+([A-Za-z_]\w*)\s*\{[^{}]*\}\s*([A-Za-z_]\w*)\s*;/.exec(line);
      const wholeName = whole && whole[1] !== whole[2] ? scoped(classPath, whole[2]!) : null;
      if (whole && wholeName) out.push({ name: wholeName, type: whole[1]!, line: i + 1 });
      // A class whose body sits on this line: `struct Garage { typedef Boot* Shelf; void tidy(Shelf); };`.
      const oneLine = ONE_LINE_CLASS.exec(line);
      if (oneLine && !whole) {
        for (const piece of oneLine[2]!.split(";")) readAliasStatement(`${piece.replace(/^\s*(?:public|private|protected)\s*:/, "")};`, [...classPath, oneLine[1]!], i + 1, out);
      }
    }

    // A `typedef struct car {` block closing on this line with the alias: `} car_t;`.
    const top = stack.at(-1);
    if (top?.typedefOf && /^\s*\}/.test(line)) {
      const m = /^\s*\}\s*([A-Za-z_]\w*)\s*[;,]/.exec(line);
      if (m && m[1] !== top.typedefOf && stack.slice(0, -1).every((s) => s.kind !== "block")) {
        const path = [...stack.slice(0, -1).filter((s) => s.kind === "class").map((s) => s.name), m[1]!].join("::");
        out.push({ name: path, type: top.typedefOf, line: i + 1 });
      }
    }

    // Scopes this line opens and closes.
    const head = CLASS_HEAD.exec(line);
    if (NAMESPACE_HEAD.test(line) && !/=/.test(line)) pending = { kind: "namespace", name: "" };
    else if (head && !/^\s*(?:typedef|using)\b[^{]*;/.test(line) && !/\)\s*(?:const\s*)?\{?\s*$/.test(line)) {
      pending = { kind: "class", name: head[2] ?? "", ...(head[1] && head[2] ? { typedefOf: head[2] } : {}) };
    }
    for (const ch of line) {
      if (ch === "{") {
        stack.push(pending ?? { kind: "block", name: "" });
        pending = null;
      } else if (ch === "}") {
        stack.pop();
      } else if (ch === ";" && pending) {
        pending = null;
      }
    }
    if (line.trim()) previous = line;
  }
  return out;
}
