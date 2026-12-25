import type { Node, Tree } from "web-tree-sitter";
import { ImportExportExtractor } from "../../imports-exports/base.js";
import type { ImportInfo, ExportInfo, Language } from "../../imports-exports/base.js";
import { spawnImports } from "../shared/process-spawns.js";
import { catchesImportError, pythonLoadTimeNames } from "./load-time.js";
import { isDottedName } from "./identifiers.js";

/**
 * Statements that hold other statements. An import is a statement, so it can
 * only sit directly in one of these — never inside an expression — and the
 * import walk descends nothing else, keeping it to the statement skeleton
 * rather than the whole tree.
 */
const STATEMENT_CONTAINERS = new Set([
  "block",
  "if_statement", "elif_clause", "else_clause",
  "try_statement", "except_clause", "except_group_clause", "finally_clause",
  "with_statement", "for_statement", "while_statement",
  "match_statement", "case_clause",
  "function_definition", "class_definition", "decorated_definition",
]);

/** `if TYPE_CHECKING:` / `if typing.TYPE_CHECKING:` — the branch only a type checker runs. */
function isTypeCheckingGuard(ifStatement: Node): boolean {
  const condition = ifStatement.childForFieldName("condition")?.text;
  return condition === "TYPE_CHECKING" || condition === "typing.TYPE_CHECKING";
}

/**
 * A module loaded by name at run time: `importlib.import_module("app.rules")`, a bare `import_module("app.rules")`
 * (`from importlib import import_module`) and `__import__("app.rules")`. Only a literal, absolute dotted name —
 * a computed one names no module. The module is loaded on demand (`dynamic`), nothing of it bound.
 */
function dynamicImports(sourceText: string): ImportInfo[] {
  if (!sourceText.includes("import_module") && !sourceText.includes("__import__")) return [];
  const out: ImportInfo[] = [];
  const re = /(?<![\w.])(?:importlib\.)?(?:import_module|__import__)\(\s*(['"])([A-Za-z_][\w]*(?:\.[A-Za-z_]\w*)*)\1/g;
  for (const m of sourceText.matchAll(re)) {
    const lineStart = sourceText.lastIndexOf("\n", m.index!) + 1;
    if (/^\s*#/.test(sourceText.slice(lineStart, m.index!))) continue;
    out.push({
      source: m[2]!,
      specifiers: [],
      isDefault: false,
      isNamespace: true,
      isType: false,
      dynamic: true,
      line: sourceText.slice(0, m.index!).split("\n").length,
    });
  }
  return out;
}

export class PythonImportExportExtractor extends ImportExportExtractor {
  readonly languages: Language[] = ["python"];

  /**
   * Imports at any statement depth, not just module level: a function-local
   * `from x import y` (the usual way to break an import cycle or defer a
   * heavy module), the `try: import ujson as json / except ImportError:`
   * fallback, and `if TYPE_CHECKING:` blocks. Missing the local one left
   * every call through it classified as internal and unlinkable. Imports
   * under a TYPE_CHECKING guard are type-only (`isType`) — they exist for
   * annotations and never bind at runtime.
   */
  override extractImports(tree: Tree, sourceText: string, opts: { embedded?: boolean } = {}): ImportInfo[] {
    this.plainImports = [];
    const imports = super.extractImports(tree, sourceText, opts);
    // `import m` binds the module, not a name inside it: where nothing reads `m` while the file loads, the import cannot
    // fail it (`from m import x` can — it needs `x` to exist already). `from` imports are `loadSafe` only when guarded or inside a function.
    if (this.plainImports.length) {
      const reads = pythonLoadTimeNames(tree.rootNode);
      for (const p of this.plainImports) if (!p.names.some((n) => reads.has(n))) p.info.lateReads = true;
    }
    this.plainImports = [];
    // Scripts it starts as processes (`subprocess.run([sys.executable, "tools/gen.py"])`): run, not loaded.
    imports.push(...spawnImports(sourceText, "python"));
    imports.push(...dynamicImports(sourceText));
    return imports;
  }

  /** Module-level `import m` infos with the names they bind, judged once the whole file is read. */
  private plainImports: Array<{ info: ImportInfo; names: string[] }> = [];

  protected collectImports(node: Node, imports: ImportInfo[], typeOnly = false, scope?: ImportInfo["scope"], guarded = false): void {
    let typeCheckingBranch: number | undefined;
    if (node.type === "if_statement" && isTypeCheckingGuard(node)) {
      typeCheckingBranch = node.childForFieldName("consequence")?.id;
    }
    // `try: from fast import x / except ImportError:` — an optional import: the failure is caught.
    const guardedBlock = node.type === "try_statement" && catchesImportError(node) ? node.childForFieldName("body")?.id : undefined;
    for (const child of node.children) {
      if (child.type === "import_statement" || child.type === "import_from_statement") {
        const before = imports.length;
        if (child.type === "import_statement") this.parseImportStatement(child, imports, typeOnly);
        else this.parseImportFromStatement(child, imports, typeOnly);
        // An import inside a function binds in that function (and the ones it holds) only.
        if (scope) for (let i = before; i < imports.length; i++) imports[i]!.scope = scope;
        for (let i = before; i < imports.length; i++) {
          const info = imports[i]!;
          if (info.isType) continue;
          if (guarded || scope) info.loadSafe = true;
          else if (child.type === "import_statement") this.plainImports.push({ info, names: info.specifiers.map((n) => n.split(".")[0]!) });
        }
      } else if (STATEMENT_CONTAINERS.has(child.type)) {
        // The span includes the decorators, as the function's own lines do.
        const own = child.type === "function_definition"
          ? { line: (child.parent?.type === "decorated_definition" ? child.parent : child).startPosition.row + 1, endLine: child.endPosition.row + 1 }
          : undefined;
        this.collectImports(child, imports, typeOnly || child.id === typeCheckingBranch, own ?? scope, guarded || child.id === guardedBlock);
      }
    }
  }

  /**
   * `import foo`, `import foo.bar`, `import foo as f, bar as b` — one import
   * per module, its source the module's dotted path and its specifier the name
   * it binds. The alias used to become the source (`import app.models as m`
   * recorded source "m"), and every module after the first in one statement
   * was dropped, so neither could ever resolve to a file.
   */
  private parseImportStatement(node: Node, imports: ImportInfo[], isType: boolean): void {
    for (const part of node.children) {
      let source: string | undefined;
      let bound: string | undefined;
      if (part.type === "dotted_name") {
        source = bound = part.text;
      } else if (part.type === "aliased_import") {
        source = part.childForFieldName("name")?.text;
        bound = part.childForFieldName("alias")?.text ?? source;
      }
      if (!source || !bound) continue;
      imports.push({
        source,
        specifiers: [bound],
        isDefault: false,
        isNamespace: true,
        isType,
        line: node.startPosition.row + 1,
      });
    }
  }

  /** `from foo import bar, baz`, `from foo import *`, `from foo import bar as b` */
  private parseImportFromStatement(node: Node, imports: ImportInfo[], isType: boolean): void {
    const moduleNode = node.childForFieldName("module_name");
    const module = moduleNode?.text ?? "";
    // Track module node position to avoid matching it as a specifier
    const moduleRow = moduleNode?.startPosition.row ?? -1;
    const moduleCol = moduleNode?.startPosition.column ?? -1;
    const specifiers: string[] = [];
    const aliases: Record<string, string> = {};
    let isNamespace = false;
    let pastImportKeyword = false;

    for (const part of node.children) {

      // Track when we pass the "import" keyword — specifiers come after it
      if (part.text === "import" && part.type !== "dotted_name") {
        pastImportKeyword = true;
        continue;
      }
      if (part.text === "from") continue;

      // Skip the module name (appears before "import" keyword)
      if (
        !pastImportKeyword &&
        part.startPosition.row === moduleRow &&
        part.startPosition.column === moduleCol
      ) continue;

      // Wildcard: from foo import *
      if (part.type === "wildcard_import") {
        isNamespace = true;
        continue;
      }

      // Only collect specifiers that appear after "import"
      if (!pastImportKeyword) continue;

      // Named specifiers inside import_list: from foo import bar, baz
      if (part.type === "import_list" || part.type === "import_from_statement_body") {
        for (const spec of part.children) {
          if (spec.type === "dotted_name" || spec.type === "identifier") {
            specifiers.push(spec.text);
          } else if (spec.type === "aliased_import") {
            pushAliased(spec, specifiers, aliases);
          }
        }
        continue;
      }

      // Bare specifiers after "import" keyword (no import_list wrapper)
      if (part.type === "dotted_name" || part.type === "identifier") {
        specifiers.push(part.text);
      } else if (part.type === "aliased_import") {
        pushAliased(part, specifiers, aliases);
      }
    }

    imports.push({
      source: module,
      specifiers,
      isDefault: false,
      isNamespace,
      isType,
      line: node.startPosition.row + 1,
      ...(Object.keys(aliases).length > 0 ? { aliases } : {}),
    });
  }

  /**
   * When the file being read is a package's `__init__.py`, the directories on
   * its path — the package names an absolute import of its own tree starts
   * with (set per `extractExports` call).
   */
  private packageDirs: ReadonlySet<string> | null = null;

  /** The file being read, for a module that names itself in `sys.modules`. */
  private currentFile: string | undefined;

  override extractExports(tree: Tree, sourceText: string, filePath?: string): ExportInfo[] {
    this.currentFile = filePath;
    this.packageDirs = filePath && /(?:^|\/)__init__\.pyi?$/.test(filePath)
      ? new Set(filePath.split("/").slice(0, -1))
      : null;
    try {
      return super.extractExports(tree, sourceText, filePath);
    } finally {
      this.packageDirs = null;
      this.currentFile = undefined;
    }
  }

  protected collectExports(node: Node, exports: ExportInfo[]): void {
    const start = exports.length;
    // In Python, top-level functions and classes are "exports"
    for (const child of node.children) {
      if (child.type === "import_from_statement") {
        reExportsOf(child, exports, this.packageDirs);
        continue;
      }

      if (child.type === "function_definition") {
        const name = child.childForFieldName("name")?.text ?? "anonymous";
        if (!name.startsWith("_")) {
          exports.push({ name, kind: "function", line: child.startPosition.row + 1 });
        }
      } else if (child.type === "class_definition") {
        const name = child.childForFieldName("name")?.text ?? "anonymous";
        if (!name.startsWith("_")) {
          exports.push({ name, kind: "class", line: child.startPosition.row + 1 });
        }
      } else if (child.type === "decorated_definition") {
        // Decorated functions/classes are also exports
        for (const inner of child.children) {
          if (inner.type === "function_definition") {
            const name = inner.childForFieldName("name")?.text ?? "anonymous";
            if (!name.startsWith("_")) {
              exports.push({ name, kind: "function", line: inner.startPosition.row + 1 });
            }
          } else if (inner.type === "class_definition") {
            const name = inner.childForFieldName("name")?.text ?? "anonymous";
            if (!name.startsWith("_")) {
              exports.push({ name, kind: "class", line: inner.startPosition.row + 1 });
            }
          }
        }
      }
    }
    // `sys.modules[__name__] = other`: the module IS `other`, so its members are forwarded as `from other import *` does.
    const shim = moduleShimOf(node, this.currentFile);
    if (shim) exports.push({ name: "*", kind: "re-export", line: shim.line, source: shim.source });
    // `__all__` is the module's public API: what `from m import *` forwards
    // and the names it means to export. A literal list narrows the exports to
    // it (a re-export of a name it lists stays, under that name).
    const all = dunderAll(node);
    if (all) {
      const keep = exports.slice(start).filter((e) => all.has(e.name));
      exports.splice(start, exports.length - start, ...keep);
    }
  }
}

/** The dotted module a top-level import binds `local` to: `from league import club` → `league.club`, `import a.b as c` → `a.b`. */
function importedModules(root: Node): Map<string, string> {
  const out = new Map<string, string>();
  for (const stmt of root.namedChildren) {
    if (stmt.type === "import_statement") {
      for (const part of stmt.namedChildren) {
        if (part.type === "aliased_import") {
          const name = part.childForFieldName("name")?.text;
          const alias = part.childForFieldName("alias")?.text;
          if (name && alias) out.set(alias, name);
        } else if (part.type === "dotted_name" && !part.text.includes(".")) out.set(part.text, part.text);
      }
    } else if (stmt.type === "import_from_statement") {
      const moduleNode = stmt.childForFieldName("module_name");
      const base = moduleNode?.text;
      if (!moduleNode || !base) continue;
      for (const part of stmt.namedChildren) {
        if (part.startIndex < moduleNode.endIndex) continue;
        const aliased = part.type === "aliased_import";
        const name = (aliased ? part.childForFieldName("name") : part)?.text;
        const local = aliased ? part.childForFieldName("alias")?.text : name;
        if (name && local && (part.type === "dotted_name" || aliased)) out.set(local, base.endsWith(".") ? base + name : `${base}.${name}`);
      }
    }
  }
  return out;
}

/**
 * A module that replaces itself in `sys.modules` at its top level — `sys.modules[__name__] = real_club`,
 * `sys.modules["league.shim"] = importlib.import_module("league.real_club")` — stands for the module it installs: a
 * caller's `shim.sign()` is a call of `real_club.sign`. The key is `__name__` or a literal naming this file's own
 * module; the value an imported module's name or `importlib.import_module` of a literal. Under a function, a
 * condition or a try block it is not the module's identity, so it counts for nothing.
 */
function moduleShimOf(root: Node, filePath: string | undefined): { source: string; line: number } | null {
  const text = root.text;
  if (!text.includes("sys.modules")) return null;
  const stem = filePath?.replace(/\.pyi?$/, "").split("/").filter(Boolean);
  if (stem && stem[stem.length - 1] === "__init__") stem.pop();
  const own = stem?.[stem.length - 1];
  let imports: Map<string, string> | undefined;
  for (const stmt of root.namedChildren) {
    if (stmt.type !== "expression_statement") continue;
    const assignment = stmt.namedChild(0);
    if (assignment?.type !== "assignment") continue;
    const left = assignment.childForFieldName("left");
    const right = assignment.childForFieldName("right");
    if (left?.type !== "subscript" || left.childForFieldName("value")?.text !== "sys.modules" || !right) continue;
    const key = left.childForFieldName("subscript");
    if (key?.text !== "__name__") {
      const literal = key?.type === "string" ? key.text.slice(1, -1) : null;
      if (!literal || !own || literal.split(".").pop() !== own) continue;
    }
    let source: string | undefined;
    if (right.type === "identifier") {
      imports ??= importedModules(root);
      source = imports.get(right.text);
    } else if (right.type === "call" && /^(?:importlib\.)?import_module$/.test(right.childForFieldName("function")?.text ?? "")) {
      const arg = right.childForFieldName("arguments")?.namedChildren[0];
      if (arg?.type === "string" && isDottedName(arg.text.slice(1, -1))) source = arg.text.slice(1, -1);
    }
    if (source) return { source, line: stmt.startPosition.row + 1 };
  }
  return null;
}

/**
 * What a module-level `from … import` forwards: a package's `__init__.py`
 * publishing its modules (`from .dependencies import *`, `from .user import
 * User as Account`) — the names a caller importing the package finds there.
 * Relative imports name the package's own modules; `import *` forwards
 * whatever it imports. A package's `__init__.py` also publishes what it names
 * absolutely from its own tree (`from app.services.user import UserService`
 * in `app/services/__init__.py` — the module's root is a directory on the
 * file's path; `from typing import Any` is a dependency, not its API).
 * Recorded as `re-export` exports with their `source`.
 */
function reExportsOf(stmt: Node, exports: ExportInfo[], packageDirs: ReadonlySet<string> | null): void {
  const module = stmt.childForFieldName("module_name")?.text ?? "";
  if (!module) return;
  const line = stmt.startPosition.row + 1;
  const wildcard = stmt.children.some((c) => c.type === "wildcard_import");
  if (wildcard) {
    exports.push({ name: "*", kind: "re-export", line, source: module });
    return;
  }
  if (!module.startsWith(".") && !packageDirs?.has(module.split(".")[0]!)) return;
  const moduleNode = stmt.childForFieldName("module_name");
  const inModule = (n: Node): boolean => !!moduleNode && n.startIndex >= moduleNode.startIndex && n.endIndex <= moduleNode.endIndex;
  for (const part of stmt.descendantsOfType(["dotted_name", "aliased_import"])) {
    if (inModule(part) || part.parent?.type === "aliased_import") continue;
    if (part.type === "aliased_import") {
      const name = part.childForFieldName("name")?.text;
      const alias = part.childForFieldName("alias")?.text;
      if (!name) continue;
      const entry: ExportInfo = { name: alias ?? name, kind: "re-export", line, source: module };
      if (alias && alias !== name) entry.sourceName = name;
      exports.push(entry);
    } else if (!part.text.includes(".")) {
      exports.push({ name: part.text, kind: "re-export", line, source: module });
    }
  }
}

/**
 * `bar as b`: the local name first (what call classification looks up), then
 * the imported name when it differs — `from pkg import sub as s` loads
 * `pkg/sub.py`, which only the original name can find — and `b` → `bar` in
 * the import's alias map, so a call of `b` is the module's `bar`.
 */
function pushAliased(node: Node, specifiers: string[], aliases: Record<string, string>): void {
  const name = node.childForFieldName("name")?.text;
  const alias = node.childForFieldName("alias")?.text;
  specifiers.push(alias ?? name ?? node.text);
  if (alias && name && alias !== name) {
    specifiers.push(name);
    aliases[alias] = name;
  }
}

/**
 * The names a module-level `__all__` lists — `= [...]`, `= (...)`, `+= [...]`,
 * and `+` of literals — or null when there is none or any part of it is not a
 * literal (`__all__ = base.__all__ + [...]`: the full list is unknown).
 */
function dunderAll(module: Node): Set<string> | null {
  let names: Set<string> | null = null;
  for (const stmt of module.namedChildren) {
    const a = stmt.type === "expression_statement" ? stmt.namedChild(0) : null;
    if (!a || (a.type !== "assignment" && a.type !== "augmented_assignment")) continue;
    if (a.childForFieldName("left")?.text !== "__all__") continue;
    const literal = literalNames(a.childForFieldName("right"));
    if (!literal) return null;
    if (a.type === "assignment") names = new Set(literal);
    else if (names) for (const n of literal) names.add(n);
    else return null;
  }
  return names;
}

/** The strings of a list/tuple literal (or a `+` of them); null when anything else is in it. */
function literalNames(node: Node | null | undefined): string[] | null {
  if (!node) return null;
  if (node.type === "binary_operator") {
    const l = literalNames(node.childForFieldName("left"));
    const r = literalNames(node.childForFieldName("right"));
    return l && r ? [...l, ...r] : null;
  }
  if (node.type !== "list" && node.type !== "tuple" && node.type !== "parenthesized_expression") return null;
  const out: string[] = [];
  for (const item of node.namedChildren) {
    if (item.type === "comment") continue;
    if (item.type !== "string") return null;
    const text = item.text.replace(/^[rbuRBU]*(['"]{1,3})([\s\S]*)\1$/, "$2");
    out.push(text);
  }
  return out;
}
