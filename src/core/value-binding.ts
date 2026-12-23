/**
 * Choosing between overloads that differ only in what they bind: a parameter taken by reference to read it, to change it
 * or to take a temporary, and a member called on an object it may change or only reads. Language-agnostic: the plugin says
 * what a call's object and arguments are as values (`CallInfo.objectValue`, `argValues`) and what a declaration binds
 * (`FunctionInfo.objectBinding`, `calls.parameterBinding`); this module only compares the two.
 */
import type { ValueBinding } from "../types/analysis.js";
import type { AliasedValue } from "../types/language-plugin.js";

/**
 * What an alias holds through the aliases it names, the outermost first (`Locked`, `const Kit&` over `Kit`): a type is only read
 * where any of them says so, but for a pointer's own constness, which is not its target's. Null where one does not say, or a
 * pointer is taken of a pointer.
 */
export function aliasedThrough(steps: ReadonlyArray<AliasedValue | null>): AliasedValue | null {
  let inner: AliasedValue = { held: "value", readonly: false };
  for (const step of [...steps].reverse()) {
    if (!step) return null;
    if (inner.held === "pointer") {
      if (step.held === "pointer") return null;
      continue;
    }
    // A `const` written on a reference changes nothing: what it refers to stays as it was.
    if (inner.held === "reference") {
      if (step.held === "pointer") return null;
      continue;
    }
    inner = { held: step.held, readonly: step.readonly || inner.readonly };
  }
  return inner;
}

/** One place an overload binds a value at: the object it is called on, or an argument. */
export interface BoundValue {
  /** What is passed (`CallInfo.argValues`: `m`, `c`, `l`, `r`); null where nothing says. */
  value: string | null;
  /** What the overload takes; null where the reading does not state it. */
  binding: ValueBinding | null;
}

/**
 * How well a value fits a binding: 0 where it cannot be passed, else the higher the better; null where the value does not
 * say. A named value of unknown constness (`l`) says only that it is no temporary. A member taking no object (`any`), or one
 * that may (`unqualified`), is never refused for its object.
 */
export function bindingRank(value: string | null, binding: ValueBinding | null): number | null {
  if (binding === null || binding === "any") return null;
  const forTemporary = binding === "temporary" || binding === "temporary-readonly";
  switch (value) {
    case "r": return binding === "named" ? 0 : binding === "readonly" ? 1 : binding === "temporary-readonly" ? 2 : 3;
    case "m": return forTemporary ? 0 : binding === "readonly" ? 1 : 2;
    case "c": return binding === "readonly" ? 1 : binding === "unqualified" ? null : 0;
    case "l": return forTemporary ? 0 : null;
    default: return null;
  }
}

/**
 * Whether an overload is the better one of two alike but for what they bind: nowhere worse, somewhere better. Two that bind
 * a value alike are equal there whatever it is, and so is one that takes no object (`any`); two that differ on a value or a
 * binding nobody states are not compared.
 */
export function bindsBetter(a: readonly BoundValue[], b: readonly BoundValue[]): boolean {
  let better = false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]!.binding === b[i]!.binding || a[i]!.binding === "any" || b[i]!.binding === "any") continue;
    const [x, y] = [bindingRank(a[i]!.value, a[i]!.binding), bindingRank(b[i]!.value, b[i]!.binding)];
    if (x === null || y === null || x < y) return false;
    if (x > y) better = true;
  }
  return better;
}
