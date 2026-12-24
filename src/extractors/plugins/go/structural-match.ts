import type { StructuralMatch } from "../../../types/language-plugin.js";

/** A name with the package before it, `...` read apart so a variadic `...Club` has no qualifier. */
const NAME_RE = /\.\.\.|(?:([A-Za-z_]\w*)\.)?([A-Za-z_]\w*)/g;
const TYPE_WORDS: ReadonlySet<string> = new Set(["func", "map", "chan", "struct", "interface"]);

/**
 * Go demands identical method signatures, and an unexported method can only be
 * satisfied from the interface's own package.
 */
export const goStructuralMatch: StructuralMatch = {
  typeKey(t, result) {
    // A result's pointer is not always kept by the extractor, so only a parameter's counts.
    let k = t?.replace(/\s+/g, "").replace(/\b[A-Za-z_]\w*\./g, "").replace(/interface\{\}/g, "any") ?? "";
    if (result) k = k.replace(/^\*/, "");
    return k === "" || /(^|[^\w])[A-Z]\d?(?!\w)/.test(k) ? null : k;
  },
  typeNames(t) {
    // The fields and methods of a type written out (`struct{ Id string }`) are names of its own.
    const text = t.replace(/\{[^{}]*\}/g, "");
    if (text.includes("{")) return [];
    const out: { name: string; qualifier?: string }[] = [];
    let inFunc = false;
    for (const [, qualifier, name] of text.matchAll(NAME_RE)) {
      if (!name) continue;
      if (qualifier) out.push({ name, qualifier });
      else if (name === "func") inFunc = true;
      // Within a function type a lower-case name may be a parameter's (`func(order *Order) error`).
      else if (!TYPE_WORDS.has(name) && !(inFunc && /^[a-z_]/.test(name))) out.push({ name });
    }
    return out;
  },
  packagePrivate: (name) => /^[a-z_]/.test(name),
  receiverKinds: true,
};
