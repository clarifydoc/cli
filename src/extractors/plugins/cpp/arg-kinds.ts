/**
 * How a declared C++ parameter or variable type folds to the key the overload chooser compares an argument kind with
 * (`calls.overloadTypeKey`; the arguments' own kinds are read by `antlr.ts`): qualifiers and references
 * left off, a pointer keeping its stars after the type (`int*`, `char**`; `const char*` is a C string and `void*` is `object`), the arithmetic types and their fixed-width spellings folded to `int`, `uint`, `long`, `ulong`, `float`, `double`, `ldouble`, … (width and signedness kept; `size_t` is `ulong`), a C string
 * (`const char*`) to `string` — what a string literal is — and the string classes (`std::string`, `QString`) to
 * `basic_string` (`wstring` and `u8string` keep their own keys: a wide string is no `string_view`), which a literal reaches only by a conversion; `string_view` keeps its own key, so a `std::string` argument
 * tells the `const std::string&` overload from the `string_view` one; any other type is its simple name.
 */
import type { ParamInfo, ValueBinding } from "../../../types/analysis.js";
import type { AliasedValue } from "../../../types/language-plugin.js";
import { ownValue } from "../../shared/own-value.js";

const KEYS: Readonly<Record<string, string>> = {
  int32_t: "int", uint32_t: "uint", wchar_t: "int", char16_t: "int", char32_t: "int",
  int16_t: "short", uint16_t: "ushort",
  int64_t: "long", uint64_t: "ulong", size_t: "ulong", ssize_t: "long", ptrdiff_t: "long", intptr_t: "long", uintptr_t: "ulong",
  int8_t: "char", uint8_t: "uchar",
  bool: "boolean", boolean: "boolean",
  string: "basic_string", wstring: "wstring", string_view: "string_view", u8string: "u8string", QString: "basic_string",
  cstring: "string",
  void: "object", object: "object",
};

/** `42` is `int`, `42u` `uint`, `42L`/`42ll` `long`, `42UL`/`42ull` `ulong`: the suffix is the trailing `u`/`l` run (no digit of any base spells either). */
export function integerLiteralKind(lower: string): string {
  let unsigned = false;
  let long = false;
  for (let i = lower.length - 1; i >= 0 && (lower[i] === "u" || lower[i] === "l"); i--) {
    if (lower[i] === "u") unsigned = true;
    else long = true;
  }
  return unsigned ? (long ? "ulong" : "uint") : long ? "long" : "int";
}

/** `2.5` is `double`, `2.5f` `float`, `2.5L` `ldouble` (a hexadecimal one's `f` may be a digit: `double`). */
export function floatingLiteralKind(lower: string): string {
  if (lower.endsWith("l")) return "ldouble";
  return lower.endsWith("f") && !lower.startsWith("0x") ? "float" : "double";
}

const INTEGER_LITERAL = /^(?:0x[\da-f][\da-f']*|0b[01][01']*|\d[\d']*)(?:u(?:ll?)?|ll?u?)?$/;
const FLOATING_LITERAL = /^(?:0x[\da-f']*(?:\.[\da-f']*)?p[-+]?\d+|(?:\d[\d']*(?:\.[\d']*)?|\.\d[\d']*)(?:e[-+]?\d+)?)[fl]?$/;

/** The kind of an unsigned numeric literal read from its text (`7ull` `ulong`, `1e-3` `double`); null for any other text, a user-defined literal (`10ms`, `1.5_span`: what its operator returns) included. */
export function numericLiteralKind(text: string): string | null {
  const lower = text.toLowerCase();
  if (INTEGER_LITERAL.test(lower)) return integerLiteralKind(lower);
  return FLOATING_LITERAL.test(lower) ? floatingLiteralKind(lower) : null;
}

/** The kind of a string, boolean, `nullptr` or unsigned numeric literal read from its text; null for any other text. */
export function literalKind(text: string): string | null {
  if (text === "true" || text === "false") return "boolean";
  if (text === "nullptr") return "null";
  return /^"(?:[^"\\]|\\.)*"$/.test(text) ? "string" : numericLiteralKind(text);
}

/** The template parameter a parameter written `T&&` forwards (a class of the name keeps its type, so only an untyped one is it), else null. */
export function cppForwardedParameter(written: string): string | null {
  return /^([A-Za-z_]\w*)\s*&&$/.exec(written.trim())?.[1] ?? null;
}

/** The key of a spelling made only of arithmetic keywords in any order (`long unsigned int`, `long long`), else null. */
function arithmeticKey(words: readonly string[]): string | null {
  if (words.length === 0 || !words.every((w) => /^(?:int|signed|unsigned|short|long|char|float|double)$/.test(w))) return null;
  if (words.includes("double")) return words.includes("long") ? "ldouble" : "double";
  if (words.includes("float")) return "float";
  const base = words.includes("char") ? "char" : words.includes("short") ? "short" : words.includes("long") ? "long" : "int";
  // Signedness is part of the key (`unsigned long` is `ulong`, `uint8_t` is `uchar`): a plain `char` stays one with the signed.
  return words.includes("unsigned") ? (base === "int" ? "uint" : `u${base}`) : base;
}

/** `const std::string&` → `basic_string`, `unsigned long long` → `long`, `const Club *` → `Club*` (core reads a pointer to a project class as the class), `const char *` → `string`, `std::vector<Club>` → `vector<Club>`, `long unsigned int` → `long`. */
export function cppOverloadTypeKey(type: string): string {
  if (type === "?" || type.startsWith("->")) return type;
  // An array (`const char[]`, an array reference's element): a character array is a C string, which a string literal is.
  if (type.endsWith("[]")) {
    const element = cppOverloadTypeKey(type.slice(0, -2));
    return element === "char" ? "string" : `${element}[]`;
  }
  let t = type.replace(/\b(?:const|volatile|constexpr|static|register|mutable|struct|class|enum|union|typename)\b/g, " ");
  // Template arguments stay, so `Box<int>` and `Box<float>` are two types.
  // From the first `<` to the last `>`, sliced rather than replaced: one cut, nothing left to re-scan.
  const lt = t.indexOf("<");
  const gt = t.lastIndexOf(">");
  const hasArgs = lt >= 0 && gt > lt;
  const args = hasArgs ? t.slice(lt, gt + 1).replace(/\s+/g, "") : "";
  const bare = hasArgs ? t.slice(0, lt) + t.slice(gt + 1) : t;
  // The stars of a pointer to a plain type (a function pointer's `(*)` is no such pointer).
  const stars = bare.includes("(") ? 0 : (bare.match(/\*/g)?.length ?? 0);
  t = bare.replace(/[&*]+/g, " ").replace(/\s+/g, " ").trim();
  t = t.replace(/^(?:::)?(?:std::)/, "").replace(/^.*::/, "");
  if (args) return `${t}${args}`;
  const key = arithmeticKey(t.split(" ")) ?? ownValue(KEYS, t);
  // A pointer to a plain `char` is a C string, which a string literal is; a pointer to `void` takes any pointer.
  if (stars === 1 && key === "char") return "string";
  if (stars === 1 && key === "object") return "object";
  // Any other pointer keeps its stars (`int*`, `uchar*`, `char**`), so it is never the value it points to: core folds an alias
  // under them, and reads a pointer to a class of the project as that class.
  return `${key ?? t}${"*".repeat(stars)}`;
}

/** A parameter's type for a key that must see its pointer: as written where it holds a `*` (`type` drops the pointer, but for a character), else `type`. */
export function keyedParamType(p: { type: string | null; typeAsWritten?: string }): string {
  return (p.typeAsWritten?.includes("*") ? p.typeAsWritten : p.type) ?? "";
}

/** A parameter list folded one way for a declaration and a definition (`keyedParamType`), so a pointer (`wchar_t*`) is no `wchar_t`. */
export const paramKey = (params: readonly Pick<ParamInfo, "type" | "typeAsWritten">[]): string => params.map((p) => cppOverloadTypeKey(keyedParamType(p)) || "_").join(",");

/** A type with its outermost template argument span cut out (`Queue<Player>*` → `Queue*`). */
export function withoutTypeArguments(type: string): string {
  const lt = type.indexOf("<");
  const gt = type.lastIndexOf(">");
  return lt >= 0 && gt > lt ? type.slice(0, lt) + type.slice(gt + 1) : type;
}

/** A word that may follow a pointer's or reference's sign and belongs to the type. */
export const POINTER_QUALIFIER = /^(?:const|volatile|restrict|__restrict|__restrict__)$/;

/**
 * Whether a parameter written `const Car*` / `Car const *` points to const (true) or to a mutable value (`Car*`, `Car* const`:
 * false); null for anything that is no single-level pointer (`Car`, `const Car&`, `Car**`).
 */
export function cppPointeeConst(written: string): boolean | null {
  const bare = withoutTypeArguments(written);
  const stars = bare.split("*");
  // One star, and only qualifiers (`const`, `volatile`, `__restrict`) after it.
  if (stars.length !== 2 || /[&\[]/.test(bare) || /[^\s\w]/.test(stars[1]!) || stars[1]!.split(/\s+/).some((w) => w !== "" && !POINTER_QUALIFIER.test(w))) return null;
  return /\bconst\b/.test(stars[0]!);
}

/** What a `&` or `&&` takes, of a parameter or after a member's parameters, with or without `const`; undefined where neither is written. */
export function referenceBinding(readonly: boolean, reference: string | undefined): ValueBinding | undefined {
  if (reference === "&&") return readonly ? "temporary-readonly" : "temporary";
  return readonly ? "readonly" : reference ? "named" : undefined;
}

/**
 * What a parameter written `const Kit&`, `Kit&` or `Kit&&` takes by reference, and the type under the reference (its `const` a
 * space away, blanks left out: a pointer's own `const` stands after its last star); null for one taken by value.
 */
export function cppParameterBinding(written: string): { binding: ValueBinding; referent: string } | null {
  const reference = /(&&?)\s*$/.exec(written);
  if (!reference || withoutTypeArguments(written).includes("(")) return null;
  const type = written.slice(0, reference.index);
  const bare = withoutTypeArguments(type);
  const readonly = /\bconst\b/.test(bare.slice(bare.lastIndexOf("*") + 1));
  return {
    binding: referenceBinding(readonly, reference[1])!,
    referent: (bare.includes("*") ? type : type.replace(/^\s*(?:const\s+)?/, "").replace(/(?:\s|\b)const\s*$/, "")).replace(/\s+/g, ""),
  };
}

/** The standard and common owning pointers, whose `->` and `*` reach the pointee. */
export const OWNING_POINTERS: readonly string[] = ["unique_ptr", "shared_ptr", "QSharedPointer", "QScopedPointer", "QPointer", "scoped_refptr", "intrusive_ptr", "ComPtr", "CComPtr", "not_null", "observer_ptr"];
const OWNING_POINTER = new RegExp(`^(?:[\\w\\s:]*[\\s:])?(?:${OWNING_POINTERS.join("|")})\\s*<([^;]*)>[\\s&]*$`);

/** Whether what an owning pointer of this type points to is only read (`unique_ptr<const Kit>`); null for any other type. */
export function owningPointerReadonly(type: string): boolean | null {
  const pointee = OWNING_POINTER.exec(type.replace(/\bconst\s*$/, ""))?.[1];
  return pointee === undefined ? null : /^const\b|\bconst$/.test(withoutTypeArguments(pointee).split(",")[0]!.trim());
}

/**
 * What an alias of a type written so holds (`calls.aliasedValue`): `const Kit&` a reference to one only read, `Kit*` and
 * `std::shared_ptr<Kit>` a pointer to one that may be changed, `Bench<const Kit>` a value. Null for a function or array type, a
 * pointer to a pointer, and a type a trait or a type parameter makes (`std::add_const_t<Kit>`, `typename T::reference`).
 */
export function cppAliasedValue(written: string): AliasedValue | null {
  const held = owningPointerReadonly(written);
  if (held !== null) return { held: "pointer", readonly: held };
  const bare = withoutTypeArguments(written).trim();
  if (/[(\[]|\b(?:typename|auto|decltype)\b|::\s*(?:\w*(?:reference|pointer)|type)\b/.test(bare) || /_t\s*</.test(written)) return null;
  const stars = bare.split("*");
  if (stars.length > 2) return null;
  return { held: stars.length === 2 ? "pointer" : bare.endsWith("&") ? "reference" : "value", readonly: /\bconst\b/.test(stars[0]!) };
}

/**
 * What a template argument written in a call is: a value (`&kick`, `3`, `-1`, `true`, `nullptr`, a character or string literal,
 * `sizeof(T)`, `Trait<T>::value`), a type (a primitive, a template-id, a pointer or reference), or null for a bare or qualified
 * name (a constant or a type) and for any expression (`N & 1`, `A < B`, `sizeof(T) * 2`, `is_x_v<T>`).
 */
export function cppTemplateArgumentKind(written: string): "type" | "value" | null {
  const t = written.trim();
  if (/^(?:&|-?\d|"|'|true$|false$|nullptr$|sizeof\b|alignof\b)/.test(t)) return /^(?:sizeof|alignof)\b/.test(t) && !/^(?:sizeof|alignof)\s*(?:\.\.\.\s*)?\([^()]*\)$/.test(t) ? null : "value";
  // Template arguments between balanced `<>` are cut out; what stays at the top level is read.
  let depth = 0;
  let flat = "";
  let templateId = false;
  for (const ch of t) {
    if (ch === "<") {
      depth++;
      templateId = true;
    } else if (ch === ">") {
      if (--depth < 0) return null;
    } else if (depth === 0) flat += ch;
  }
  if (depth !== 0) return null;
  if (/::value\s*$/.test(flat)) return "value";
  // Trailing pointer, reference and qualifier words belong to a type.
  let bare = flat.trimEnd();
  let marked = false;
  for (let prev = ""; prev !== bare; ) {
    prev = bare;
    bare = bare.replace(/\s*(?:[*&]+|\bconst|\bvolatile)$/, "");
    marked ||= prev !== bare;
  }
  if (!/^[\w:\s]*$/.test(bare) || bare.trim() === "" || /_v$/.test(bare)) return null;
  if (templateId || marked || /^(?:(?:const|volatile|unsigned|signed)\s+)*(?:int|long|short|char|float|double|bool|void|auto|wchar_t|size_t|u?int\d+_t)\b/.test(bare)) return "type";
  return null;
}
