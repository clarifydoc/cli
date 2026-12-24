import type { Node } from "web-tree-sitter";

/**
 * A C# constant string expression as text: a literal, or a concatenation of
 * literals and constants (`Clubs + "/{id}"`, `$"{ApiRoutes.Base}/clubs"`), or
 * a `nameof`, each constant a `${…}` hole a project pass fills from the class declaring it
 * (`core/module-values.ts`). Only read where the language demands a constant
 * (an attribute argument, a `const` initializer), so any name in it is one.
 * Null for anything else.
 */
export function constantString(n: Node | null, depth = 0): string | null {
  if (!n || depth > 8) return null;
  switch (n.type) {
    case "string_literal":
    case "verbatim_string_literal": {
      const content = n.namedChildren.find((c) => c.type === "string_literal_content");
      if (content) return /[\\"]/.test(content.text) ? null : content.text;
      const t = n.text.replace(/^@?"/, "").replace(/"$/, "");
      return /[\\"]/.test(t) ? null : t;
    }
    case "raw_string_literal": {
      const text = n.namedChildren.find((c) => c.type === "raw_string_content")?.text ?? "";
      return /[\\"\r\n]/.test(text) ? null : text;
    }
    case "interpolated_string_expression":
      return interpolatedString(n, depth);
    case "invocation_expression": {
      // `nameof(ClubsController.Show)` is the last name written.
      const args = n.childForFieldName("arguments")?.namedChildren ?? [];
      if (n.childForFieldName("function")?.text !== "nameof" || args.length !== 1) return null;
      return /^(?:\w+\.)*([A-Za-z_]\w*)$/.exec(args[0]!.text)?.[1] ?? null;
    }
    case "parenthesized_expression":
      return constantString(n.namedChildren[0] ?? null, depth + 1);
    case "identifier":
    case "member_access_expression":
      return /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(n.text) ? `\${${n.text}}` : null;
    case "binary_expression": {
      if (n.childForFieldName("operator")?.text !== "+") return null;
      const l = constantString(n.childForFieldName("left"), depth + 1);
      const r = l === null ? null : constantString(n.childForFieldName("right"), depth + 1);
      return l === null || r === null ? null : l + r;
    }
  }
  return null;
}

/** `$"{Clubs}/{{id}}"`: the text with each interpolated constant read; null with a format, an alignment or an escape. */
function interpolatedString(n: Node, depth: number): string | null {
  // Only a string opened by one `$` doubles a brace to write it.
  const doubled = (n.namedChildren.find((c) => c.type === "interpolation_start")?.text.match(/\$/g)?.length ?? 0) === 1;
  let out = "";
  for (const c of n.namedChildren) {
    if (c.type === "interpolation_start" || c.type === "interpolation_quote") continue;
    if (c.type === "string_content") {
      if (/[\\"\r\n]/.test(c.text)) return null;
      out += doubled ? c.text.replace(/\{\{/g, "{").replace(/\}\}/g, "}") : c.text;
      continue;
    }
    if (c.type !== "interpolation") return null;
    const parts = c.namedChildren.filter((x) => x.type !== "interpolation_brace");
    const value = parts.length === 1 ? constantString(parts[0]!, depth + 1) : null;
    if (value === null) return null;
    out += value;
  }
  return out;
}
