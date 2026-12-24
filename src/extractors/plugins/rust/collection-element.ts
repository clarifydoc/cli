import { splitTypeArgs } from "../shared/element-chain.js";

const REFERENCE = /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)+/;

/**
 * The element a declared Rust collection type states: `Vec<Player>`, `&[Player]`, `&mut Vec<Player>`,
 * `[Player; 11]`, `VecDeque<&Player>`, `Box<[Player]>`, `HashSet<Player>` → `Player`. Null for a map, an option or
 * any element that is not one type path. `dereferenced` (`clubs.get(&id)`, `clubs[&id]`, `clubs.values()`): what the
 * collection holds under a key, so a map's value too, and through the pointer or the lock around the collection.
 */
export function rustCollectionElement(type: string | null | undefined, as?: "iterated" | "dereferenced" | "received"): string | null {
  const t = (type ?? "").trim().replace(REFERENCE, "").trim();
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) return null;
    const inner = t.slice(1, -1);
    const semi = inner.lastIndexOf(";");
    return classOf(semi >= 0 ? inner.slice(0, semi) : inner);
  }
  const m = /^(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)\s*<([\s\S]+)>$/.exec(t);
  if (!m) return null;
  const args = splitTypeArgs(m[2]!);
  if (as === "dereferenced") {
    if (/^(?:Box|Rc|Arc|Mutex|RwLock|RefCell)$/.test(m[1]!)) return args.length === 1 ? rustCollectionElement(args[0], as) : null;
    if (/^(?:HashMap|BTreeMap|IndexMap)$/.test(m[1]!)) return args.length >= 2 ? classOf(args[1]!) : null;
  }
  if (m[1] === "Box" || m[1] === "Rc" || m[1] === "Arc") return args.length === 1 && args[0]!.trim().startsWith("[") ? rustCollectionElement(args[0]) : null;
  if (!/^(?:Vec|VecDeque|HashSet|BTreeSet|BinaryHeap|LinkedList)$/.test(m[1]!) || args.length < 1) return null;
  return classOf(args[0]!);
}

/** The parameters a function type states: `FnOnce(&Club, u32) -> bool`, `impl for<'a> Fn(&'a Club)`, `Box<dyn FnMut(Club) + Send>`; null for any other type. */
export function rustFunctionTypeParameters(type: string): string[] | null {
  const boxed = /^(?:[a-z_]\w*::)*(?:Box|Rc|Arc|Option)\s*<([\s\S]*)>$/.exec(type.trim());
  if (boxed) return rustFunctionTypeParameters(boxed[1]!);
  const m = /^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(?:(?:impl|dyn)\s+)?(?:for\s*<[^<>]*>\s*)?(?:(?:[a-z_]\w*::)*Fn(?:Once|Mut)?|fn)\s*\(/.exec(type.trim());
  if (!m) return null;
  const text = type.trim();
  let depth = 1;
  for (let i = m[0].length; i < text.length; i++) {
    if ("([".includes(text[i]!)) depth++;
    else if (")]".includes(text[i]!) && --depth === 0) return splitTypeArgs(text.slice(m[0].length, i));
  }
  return null;
}

function classOf(raw: string): string | null {
  const t = raw.trim().replace(REFERENCE, "").trim();
  return /^(?:[A-Za-z_]\w*::)*[A-Z]\w*$/.test(t) ? t : null;
}
