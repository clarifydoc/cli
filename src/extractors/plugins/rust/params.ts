import type { ParamInfo } from "../../../types/analysis.js";
import { extractParamsFromDeclaration } from "../shared/regex-base.js";
import { splitRustList } from "./lexicon.js";
import { stripTypeModifiers } from "../../shared/type-parser.js";

/** Bare the Rust type identifier — `&'a mut User` / `*const User` → `User`. */
export function stripRustTypeModifiers(raw: string): string {
  return stripTypeModifiers(raw, "rust");
}

/** The most lines a parameter list is read over: one parameter stands on each, and a generated or a central function has some forty. */
export const PARAM_LINES = 50;

/**
 * The parameters of the function `name` declared on `code[i]`, in lines without comments. A list whose `)` is missing runs on
 * into the body, where a `;` stands outside of `[Kit; 4]`: it is none.
 */
export function rustParamsAt(code: readonly string[], i: number, name: string): ParamInfo[] {
  return extractParamsFromDeclaration(code as string[], i, name, parseRustParam, false, false, PARAM_LINES, splitRustParams);
}

/** `splitRustList` of a parameter list, nothing where it holds a statement. */
export function splitRustParams(list: string): string[] {
  let open = 0;
  for (const ch of list) {
    if (ch === "[") open++;
    else if (ch === "]") open--;
    else if (ch === ";" && open <= 0) return [];
  }
  return splitRustList(list);
}

/** Parameters whose name is only a part of the value: `State(Clubs { db, .. }): State<Clubs>` names `db`, which is no `Clubs`. */
const PARTS = new WeakSet<ParamInfo>();

/** Whether the parameter's type is that of the value its pattern takes apart, and not of its name. */
export function bindsPart(param: ParamInfo): boolean {
  return PARTS.has(param);
}

/**
 * One parameter: `name: Type`, `mut name: Type`, or a destructuring pattern
 * the web frameworks lean on — `Json(payload): Json<CreateUser>`,
 * `Path((id, sub)): Path<(u64, u64)>`, `Query(ListParams { page, .. }): Query<ListParams>`.
 * The pattern side is split from the type at the first `:` that is not a
 * `::` path separator; the name is the bound identifier inside the pattern
 * (the first lowercase binding for a tuple/struct pattern), the type is kept
 * whole so `bindParam` can read the extractor wrapper off it.
 */
export function parseRustParam(paramText: string): ParamInfo | null {
  const trimmed = paramText.trim();
  if (!trimmed) return null;
  if (trimmed === "self" || trimmed === "&self" || trimmed === "&mut self" || /^&?(?:mut\s+)?self\s*:/.test(trimmed)) return null;
  const colon = trimmed.search(/(?<!:):(?!:)/);
  if (colon < 0) return null;
  const pattern = trimmed.slice(0, colon).trim().replace(/^mut\s+/, "");
  const type = trimmed.slice(colon + 1).trim();
  if (!type) return null;
  let name: string | null = null;
  if (/^[a-zA-Z_]\w*$/.test(pattern)) name = pattern;
  else {
    // `Json(payload)` / `Path((id, sub))` / `Query(Params { page, .. })` — the
    // first identifier that is a binding, not a type/wrapper name.
    const idents = [...pattern.matchAll(/[a-zA-Z_]\w*/g)].map((m) => m[0]);
    name = idents.find((id) => /^[a-z_]/.test(id) && id !== "mut" && id !== "ref") ?? null;
  }
  if (!name) return null;
  const param: ParamInfo = { name, type: stripRustTypeModifiers(type), defaultValue: null };
  if (name !== pattern && !/^[\w:]+\(\s*(?:ref\s+)?(?:mut\s+)?\w+\s*\)$/.test(pattern)) PARTS.add(param);
  return param;
}
