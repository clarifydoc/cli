import { splitTopLevel } from "../../shared/split-top-level.js";

/** The type a possibly absent one states: `Optional[T]`, `T | None`, `Union[T, None]` and a quoted `"T"` → `T`. Null for a union of several. */
function presentType(type: string): string | null {
  const written = type.trim().replace(/^(['"])(.*)\1$/s, "$2").trim();
  const wrapped = /^(?:typing\.)?(?:Optional|Union)\[(.+)\]$/s.exec(written);
  const arms = splitTopLevel(wrapped?.[1] ?? written, { ...(wrapped ? {} : { sep: "|" }), trim: true, dropBlank: true }).filter((a) => a !== "None");
  if (arms.length !== 1) return null;
  return arms[0] === written ? written : presentType(arms[0]!);
}

/**
 * `LanguagePluginManifest.tupleElementsOf` for Python: `tuple[Club, Car]` → `["Club", "Car"]`, `tuple[Club, ...]` and
 * `list[Club]` → `{ each: "Club" }`, through `Optional[…]` and `… | None` (the absent value unpacks to nothing). Null
 * for any other type, and for a tuple whose length a star leaves open (`tuple[Club, *Rest]`).
 */
export function pythonTupleElements(returnType: string): string[] | { each: string } | null {
  const m = /^(?:typing\.)?(tuple|Tuple|list|List|Sequence)\[(.+)\]$/s.exec(presentType(returnType) ?? "");
  if (!m) return null;
  const parts = splitTopLevel(m[2]!, { trim: true, dropBlank: true }).map((p) => p.replace(/^(['"])(.*)\1$/, "$2"));
  if (parts.length === 0 || parts.some((p) => p.startsWith("*"))) return null;
  if (!/^tuple$/i.test(m[1]!)) return parts.length === 1 ? { each: parts[0]! } : null;
  if (parts.length === 2 && parts[1] === "...") return { each: parts[0]! };
  return parts.includes("...") ? null : parts;
}
