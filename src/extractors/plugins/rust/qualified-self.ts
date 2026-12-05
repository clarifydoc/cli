/**
 * A qualified-self call `<Club as Ranked>::rank(x)` / `<Club>::rank(x)` / `<[u8]>::chunks(x)`, as both readers (the
 * regex patterns and the ANTLR reader) name it: a call of the trait's (or, with no trait, the type's) member, written
 * as the path call `Ranked::rank` is, never a bare call of the method's name. A named self type is the fallback
 * (`fallbackName`, `fallbackReceiverType`): where the trait is no project trait (`<Packet as ::protobuf::Message>::
 * default_instance()`), the type's own impl of the method links. `Self` (one type may implement the method for several
 * traits) and a generic parameter by Rust's naming (`T`, `SF`: one or two capitals) state no fallback. A self type no
 * name spells (a slice, a primitive, a tuple, a reference) has no member a project declares, so with no trait it is no call.
 */
export interface QualifiedSelfCall {
  name: string;
  leafName: string;
  receiverType: string;
  fallbackName?: string;
  fallbackReceiverType?: string;
}

/** `Vec<u8>` → `Vec`: generic arguments (any nesting) are no part of the owner's name. */
function withoutGenerics(text: string): string {
  let out = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "<") depth++;
    else if (ch === ">") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

const OWNER_PATH = /^(?:[A-Za-z_]\w*::)*[A-Z]\w*$/;

/** `selfType` and `trait` are the texts between `<` and `>` (the trait null when there is no `as`). */
export function qualifiedSelfCall(selfType: string, trait: string | null, leaf: string): QualifiedSelfCall | null {
  const clean = (t: string): string => withoutGenerics(t).replace(/\s+/g, "").replace(/^::/, "");
  const selfPath = clean(selfType);
  const path = trait ? clean(trait) : selfPath;
  if (!OWNER_PATH.test(path)) return null;
  const ownerOf = (p: string): string => p.slice(p.lastIndexOf(":") + 1);
  const call: QualifiedSelfCall = { name: `${ownerOf(path)}.${leaf}`, leafName: leaf, receiverType: path };
  if (trait && OWNER_PATH.test(selfPath) && selfPath !== "Self" && !/^[A-Z][A-Z0-9]?$/.test(selfPath)) {
    call.fallbackName = `${ownerOf(selfPath)}.${leaf}`;
    call.fallbackReceiverType = selfPath;
  }
  return call;
}

/** The text of `<…>` between the `<` at `open` and its `>`: the self type, and the trait after a top-level ` as `. */
export function splitQualifiedSelf(inner: string): { selfType: string; trait: string | null } {
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "<" || ch === "[" || ch === "(") depth++;
    else if (ch === ">" || ch === "]" || ch === ")") depth--;
    else if (depth === 0 && ch === " " && inner.startsWith(" as ", i)) {
      return { selfType: inner.slice(0, i).trim(), trait: inner.slice(i + 4).trim() };
    }
  }
  return { selfType: inner.trim(), trait: null };
}
