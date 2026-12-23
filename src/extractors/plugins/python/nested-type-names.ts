import type { Node } from "web-tree-sitter";
import { escapeRegex } from "../shared/path-utils.js";

/** A class declared inside something else, the only file that can have a nested one. */
const INDENTED_CLASS = /^[^\S\r\n\u2028\u2029]+class\s/m;

/** A type whose quoted parts are values, not names. */
const LITERAL_TYPE = /\bLiteral\s*\[/;

/** A type the source writes for later: every class of the body can be named, not only those above it. */
const POSTPONED = /^from\s+__future__\s+import\s[^\n]*\bannotations\b/m;

/** The classes one class body nests, by the bare name that means them there: the path that names each from anywhere, and the row it starts on. */
type NestedNames = ReadonlyMap<string, { path: string; row: number; bare: RegExp }>;

/**
 * Spells a type of a class body or of a header in it by the path of the nested class it means (`Kit` in `def make(self)
 * -> Kit` of `class Club: class Kit` → `Club.Kit`), where the file gives the bare name another meaning too: a second class
 * of the name, an import, a star import that may bring one, a name of the module. Elsewhere the type stays as written.
 */
export class NestedTypeNames {
  private readonly byOwner = new Map<number, Map<string, { path: string; row: number; bare: RegExp }>>();
  private readonly postponed: boolean;

  /** `bound`: the names the module itself binds, by an import or an assignment. */
  constructor(root: Node, sourceText: string, bound: { has(name: string): boolean }) {
    this.postponed = sourceText.includes("__future__") && POSTPONED.test(sourceText);
    if (!INDENTED_CLASS.test(sourceText)) return;
    const classes = root.descendantsOfType("class_definition");
    const count = new Map<string, number>();
    for (const c of classes) count.set(nameOf(c!), (count.get(nameOf(c!)) ?? 0) + 1);
    const star = /^[^\S\r\n\u2028\u2029]*from\s[^\n]*\simport\s*\*/m.test(sourceText);
    // In source order an owner's own path is known before its nested classes are met.
    const paths = new Map<number, string>();
    for (const c of classes) {
      const name = nameOf(c!);
      const owner = classAround(c!);
      const path = owner ? `${paths.get(owner.startIndex) ?? nameOf(owner)}.${name}` : name;
      paths.set(c!.startIndex, path);
      if (!owner || !(star || count.get(name)! > 1 || bound.has(name))) continue;
      const names = this.byOwner.get(owner.startIndex) ?? new Map<string, { path: string; row: number; bare: RegExp }>();
      names.set(name, { path, row: c!.startPosition.row, bare: new RegExp(`(?<![\\w.])${escapeRegex(name)}(?!\\w)`, "g") });
      this.byOwner.set(owner.startIndex, names);
    }
  }

  /** `type` as the header or statement `node` writes it, its bare nested names by their paths. */
  spelled<T extends string | null>(type: T, node: Node): T {
    const names = type && this.byOwner.size > 0 ? this.around(node) : undefined;
    if (!type || !names || LITERAL_TYPE.test(type)) return type;
    let out: string = type;
    const row = node.startPosition.row;
    const later = this.postponed || /["']/.test(type);
    for (const { path, row: declared, bare } of names.values()) if (later || declared < row) out = out.replace(bare, path);
    return out as T;
  }

  private around(node: Node): NestedNames | undefined {
    const owner = classAround(node);
    return owner ? this.byOwner.get(owner.startIndex) : undefined;
  }
}

function nameOf(cls: Node): string {
  return cls.childForFieldName("name")?.text ?? "";
}

/** The class whose own body holds `node`, a block of it included; none where a function stands between. */
function classAround(node: Node): Node | null {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === "class_definition") return at;
    if (at.type === "function_definition" || at.type === "lambda") return null;
  }
  return null;
}
