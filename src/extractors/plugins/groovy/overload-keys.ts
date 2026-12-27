/**
 * How a declared Groovy parameter type folds to the key the overload chooser compares an argument's kind with
 * (`calls.overloadTypeKey`): a primitive and its box are one key, `String`, `GString` and `CharSequence` the `string` a
 * literal states, `Object` and `def` the top type; `Closure` the open lambda key `->`; any other type is its simple name without type arguments.
 */

import { ownValue } from "../../shared/own-value.js";

const VALUE_KEYS: Readonly<Record<string, string>> = {
  int: "int", Integer: "int", long: "long", Long: "long", short: "short", Short: "short", byte: "byte", Byte: "byte",
  float: "float", Float: "float", double: "double", Double: "double", char: "char", Character: "char",
  boolean: "boolean", Boolean: "boolean", String: "string", GString: "string", CharSequence: "string",
  Object: "object", def: "object",
};

/** `Integer` → `int`, `java.lang.String` → `string`, `List<Club>` → `List`, `Club[]` → `Club[]`. */
export function groovyOverloadTypeKey(type: string): string {
  if (type.startsWith("->")) return type;
  const t = type.replace(/@[\w.]+(?:\([^)]*\))?\s*/g, "").replace(/\s+/g, "");
  const array = /(?:\[\])+$/.exec(t)?.[0] ?? "";
  const name = t.replace(/<.*$/s, "").replace(/(?:\[\])+$/, "").replace(/\.\.\.$/, "").split(".").pop()!;
  // A `Closure` parameter takes a closure of any shape: the open lambda key, which a closure argument fits.
  if (name === "Closure" && array === "") return "->";
  return (ownValue(VALUE_KEYS, name) ?? name) + array;
}
