import type { Node } from "web-tree-sitter";
import type { Language, TypeReference, TypeUsageKind } from "../../types/analysis.js";
import { emitTypeRefs, type TypeRefContext } from "./type-parser.js";
import { typeParameterNamesOf } from "../plugins/shared/type-parameter-bounds.js";

/**
 * Shared helpers for the per-plugin AST type-reference walkers
 * (plugins/<lang>/type-references.ts).
 */

/**
 * Thin wrapper that builds a TypeRefContext from the per-walker positional
 * args and delegates emission to the shared `emitTypeRefs`. Keeps the
 * walker call sites unchanged while routing all parsing/dedup through one
 * place.
 */
export function emitParsed(
  rawType: string,
  language: Language,
  kindAtBase: TypeUsageKind,
  filePath: string,
  line: number,
  sourceSymbol: string,
  sourceClass: string | undefined,
  out: TypeReference[],
  confidenceOverride?: "EXTRACTED" | "INFERRED" | "AMBIGUOUS",
): void {
  const ctx: TypeRefContext = { filePath, language, line, sourceSymbol, sourceClass };
  emitTypeRefs(rawType, kindAtBase, ctx, out, confidenceOverride ?? "EXTRACTED");
}

export function findChildByType(node: Node, type: string): Node | null {
  for (const c of node.children) {
    if (c && c.type === type) return c;
  }
  return null;
}

export function lineOf(node: Node): number {
  return node.startPosition.row + 1;
}

export function stripLeadingColon(s: string): string {
  return s.trim().replace(/^:\s*/, "");
}

/**
 * Drop the references from index `start` on whose type is a type parameter in `shadow`: a name the enclosing
 * generic declaration binds (`function pick<Player>(p: Player)`) is a placeholder, not the project class of that name.
 */
export function dropShadowed(refs: TypeReference[], start: number, shadow: ReadonlySet<string> | undefined): void {
  if (!shadow || refs.length === start) return;
  let kept = start;
  for (let i = start; i < refs.length; i++) if (!shadow.has(refs[i]!.typeName)) refs[kept++] = refs[i]!;
  refs.length = kept;
}

/** `shadow` plus the names `decl`'s own type-parameter list binds (the same set when it has none). */
export function withTypeParameters(shadow: ReadonlySet<string> | undefined, decl: Node): ReadonlySet<string> | undefined {
  const names = typeParameterNamesOf(decl);
  return names ? new Set([...(shadow ?? []), ...names]) : shadow;
}

/** `shadow` plus `names` (the same set when there are none). */
export function withNames(shadow: ReadonlySet<string> | undefined, names: readonly string[]): ReadonlySet<string> | undefined {
  return names.length > 0 ? new Set([...(shadow ?? []), ...names]) : shadow;
}
