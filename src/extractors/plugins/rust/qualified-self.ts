/**
 * A qualified-self call `<Club as Ranked>::rank(x)` / `<Club>::rank(x)` / `<[u8]>::chunks(x)`, as both readers (the
 * regex patterns and the ANTLR reader) name it: a call of the trait's (or, with no trait, the type's) member, written
 * as the path call `Ranked::rank` is, never a bare call of the method's name. A named self type is the fallback
 * (`fallbackName`, `fallbackReceiverType`): where the trait is no project trait (`<Packet as ::protobuf::Message>::
 * default_instance()`), the type's own impl of the method links. `Self` (one type may implement the method for several
 * traits: `fallbackTrait` names the trait, and the linker takes the enclosing type's impl of it, never the caller)
 * and a generic parameter by Rust's naming (`T`, `SF`: one or two capitals) state no fallback. A self type no name spells (a slice, a primitive, a tuple, a reference) has no member a project declares, so with no trait it is no call.
 */
export interface QualifiedSelfCall {
  name: string;
  leafName: string;
  receiverType: string;
  fallbackName?: string;
  fallbackReceiverType?: string;
  /** `<Self as Ranked>::rank`: the trait whose impl on the enclosing type is the fallback (`CallInfo.fallbackTrait`). */
  fallbackTrait?: string;
  /** A library path: its noise-named leaf stays until the file's own bindings say whether the root is the library (module-calls.ts). */
  keepNoise?: true;
}

/** 1 where a `<` opens at `at`, -1 where a `>` closes there, 0 for all else: the `>` of an arrow (`fn() -> u8`) closes nothing. */
function angleTurn(text: string, at: number): number {
  return text[at] === "<" ? 1 : text[at] === ">" && text[at - 1] !== "-" ? -1 : 0;
}

/** Where the `>` stands that closes the `<` at `open`, or -1. */
export function closeAngle(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const turn = angleTurn(text, i);
    depth += turn;
    if (turn < 0 && depth === 0) return i;
  }
  return -1;
}

/** The line with each turbofish `::<T, Vec<(u8, u8)>>` blanked, so that `x.parse::<T>(` reads as the call `x.parse(`. */
export function withoutTurbofish(line: string): string {
  let out = "";
  let from = 0;
  for (let open = line.indexOf("::<"); open >= 0; open = line.indexOf("::<", from)) {
    const close = closeAngle(line, open + 2);
    // One that goes on below this line.
    if (close < 0) break;
    out += line.slice(from, open) + " ".repeat(close + 1 - open);
    from = close + 1;
  }
  return out + line.slice(from);
}

/** `Vec<u8>` → `Vec`: generic arguments (any nesting) are no part of the owner's name. */
function withoutGenerics(text: string): string {
  let out = "";
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const turn = angleTurn(text, i);
    if (turn !== 0) depth = Math.max(0, depth + turn);
    else if (depth === 0) out += text[i];
  }
  return out;
}

/**
 * A path into the standard library (`std::error::Error`, `::core::fmt::Display`): no project type is named by its last
 * segment. A module of the library follows the root (`core::Club` is a crate renamed `core` by `use league::club as core`).
 */
export function isLibraryTypePath(path: string): boolean {
  return LIBRARY_TYPE_PATH.test(path);
}

/** The roots of the standard library's crates, the head of every path into them. */
export const LIBRARY_ROOTS: ReadonlySet<string> = new Set(["std", "core", "alloc"]);

const LIBRARY_TYPE_PATH = new RegExp(String.raw`^(?:::)?(?:${[...LIBRARY_ROOTS].join("|")})\s*::\s*[a-z_]\w*\s*::`);

const OWNER_PATH = /^(?:[A-Za-z_]\w*::)*[A-Z]\w*$/;

/** `selfType` and `trait` are the texts between `<` and `>` (the trait null when there is no `as`). */
export function qualifiedSelfCall(selfType: string, trait: string | null, leaf: string): QualifiedSelfCall | null {
  const clean = (t: string): string => withoutGenerics(t).replace(/\s+/g, "").replace(/^::/, "");
  const selfPath = clean(selfType);
  const path = trait ? clean(trait) : selfPath;
  if (!OWNER_PATH.test(path)) return null;
  const ownerOf = (p: string): string => p.slice(p.lastIndexOf(":") + 1);
  // A standard-library trait is named as the path call of its module path, which no project type of that last name answers.
  const call: QualifiedSelfCall = isLibraryTypePath(path)
    ? { name: `${path}::${leaf}`, leafName: leaf, receiverType: "", keepNoise: true }
    : { name: `${ownerOf(path)}.${leaf}`, leafName: leaf, receiverType: path };
  if (trait && OWNER_PATH.test(selfPath) && selfPath !== "Self" && !/^[A-Z][A-Z0-9]?$/.test(selfPath)) {
    call.fallbackName = `${ownerOf(selfPath)}.${leaf}`;
    call.fallbackReceiverType = selfPath;
  } else if (trait && selfPath === "Self") {
    call.fallbackTrait = ownerOf(path);
  }
  return call;
}

/** The text between a qualified-self path's `<` and `>`, split into the self type and the trait after a top-level ` as `. */
export function splitQualifiedSelf(inner: string): { selfType: string; trait: string | null } {
  let depth = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth--;
    else if (ch === "<" || ch === ">") depth += angleTurn(inner, i);
    else if (depth === 0 && ch === " " && inner.startsWith(" as ", i)) {
      return { selfType: inner.slice(0, i).trim(), trait: inner.slice(i + 4).trim() };
    }
  }
  return { selfType: inner.trim(), trait: null };
}

/**
 * Where the qualified-self path `<Type as Trait>` / `<[u8]>` that ends in the `>` at `close` opens, or -1 when the `>`
 * closes something else (a generic list after a name, `Foo<T>`): the `<` stands where a path begins, not after a name.
 */
export function qualifiedSelfOpen(line: string, close: number): number {
  let depth = 0;
  for (let i = close; i >= 0; i--) {
    const turn = i === close ? -1 : angleTurn(line, i);
    depth -= turn;
    if (turn > 0 && depth === 0) {
      let before = i - 1;
      while (before >= 0 && line[before] === " ") before--;
      return before < 0 || !/[\w>:]/.test(line[before]!) ? i : -1;
    }
  }
  return -1;
}

/** Whether the name starting at `at` is the leaf of a qualified-self path (`<Club as Ranked>::rank(`): the path's own pattern names it, never the baseline. */
export function qualifiedSelfLeafAt(line: string, at: number): boolean {
  return at >= 3 && line.startsWith(">::", at - 3) && qualifiedSelfOpen(line, at - 3) >= 0;
}
