import type { Node, Tree } from "web-tree-sitter";
import { ImportExportExtractor } from "../../imports-exports/base.js";
import type { ImportInfo, ExportInfo, Language } from "../../imports-exports/base.js";
import { enclosingFunctionNode, FUNCTION_NODE, paramNames, stripQuotes } from "../../shared/node-helpers.js";
import { spawnImports } from "../shared/process-spawns.js";
import { placesOf } from "./mentions.js";
import { ownValue } from "../../shared/own-value.js";
import { commonJsExport } from "./commonjs-exports.js";
import { exportedFunction, FUNCTION_EXPRESSIONS, handlerOf, peelTypes, wrappedDefaultName, wrappedFunction } from "./wrapped-functions.js";
import { tableEntry } from "./functions-classes.js";
import { bindingScopeAt, boundBelowModuleAt } from "./block-scope.js";
import { moduleLoaders } from "./loaded-members.js";
import { jsLoadTimeNames } from "./load-time.js";

/** Initializer node types that make a `const` export a function. */
const FUNCTION_VALUE_TYPES: ReadonlySet<string> = new Set([
  "arrow_function", "function_expression", "function", "generator_function",
]);

/**
 * The names an exported declaration binds. A `const`/`let`/`var` statement
 * has no `name` field — its declarators do, and one statement can bind
 * several (`export const a = 1, b = 2`) or destructure (`export const { a, b }
 * = obj`). Reading only the statement's `name` recorded every such export as
 * "anonymous".
 */
function declaredNames(declaration: Node): string[] {
  if (declaration.type === "lexical_declaration" || declaration.type === "variable_declaration") {
    const names: string[] = [];
    for (const d of declaration.children) {
      if (d.type !== "variable_declarator") continue;
      const name = d.childForFieldName("name");
      if (name) collectPatternNames(name, names);
    }
    return names;
  }
  // `export declare const x: T` / `export declare function f(): void`.
  if (declaration.type === "ambient_declaration") {
    return declaration.namedChildren.flatMap((c) => declaredNames(c));
  }
  const name = declaration.childForFieldName("name")?.text;
  return name ? [name] : [];
}

function collectPatternNames(node: Node, out: string[]): void {
  switch (node.type) {
    case "identifier":
    case "shorthand_property_identifier_pattern":
      out.push(node.text);
      return;
    case "pair_pattern": {
      const value = node.childForFieldName("value");
      if (value) collectPatternNames(value, out);
      return;
    }
    case "assignment_pattern": {
      const left = node.childForFieldName("left");
      if (left) collectPatternNames(left, out);
      return;
    }
    case "object_assignment_pattern":
    case "rest_pattern":
    case "object_pattern":
    case "array_pattern":
      for (const c of node.namedChildren) collectPatternNames(c, out);
      return;
  }
}

/** One static import: what it binds, and where the statement is written. */
export interface ImportBindings {
  info: ImportInfo;
  names: string[];
  /** 0-based row of the statement's first line. */
  row: number;
  text: string;
}

/** The names an `import` statement binds in the file: default, named (by alias), namespace. */
function localBindings(stmt: Node): string[] {
  const out: string[] = [];
  for (const part of stmt.children) {
    if (part.type !== "import_clause") continue;
    for (const clause of part.children) {
      if (clause.type === "identifier") out.push(clause.text);
      else if (clause.type === "named_imports") {
        for (const spec of clause.children) {
          if (spec.type !== "import_specifier") continue;
          const local = spec.childForFieldName("alias") ?? spec.childForFieldName("name");
          if (local) out.push(local.text);
        }
      } else if (clause.type === "namespace_import") {
        const ids = clause.children.filter((c) => c.type === "identifier");
        const alias = ids[ids.length - 1];
        if (alias) out.push(alias.text);
      }
    }
  }
  return out;
}

/**
 * Mark the bindings nothing else in the file mentions. Read off the text with
 * the import statements blanked, so a name counts as used wherever it is
 * written — a comment or a string included: an unused import is an
 * accusation, and this errs toward withholding it. `x.Name` is a property,
 * not the binding; `...Name` is the binding. A file with JSX uses `React`
 * (the classic runtime), and a `@jsx` pragma uses the factory it names.
 */
export function markUnusedBindings(sourceText: string, imports: ImportBindings[]): void {
  // Each statement found by its own text from the start of its row: rows are lines in any encoding.
  const lineStarts = [0];
  for (let i = 0; i < sourceText.length; i++) if (sourceText.charCodeAt(i) === 10) lineStarts.push(i + 1);
  const blank = new Uint8Array(sourceText.length);
  for (const b of imports) {
    // The same statement twice on a line: the second one is the next that is not blanked yet.
    let at = sourceText.indexOf(b.text, lineStarts[b.row] ?? 0);
    while (at >= 0 && (blank[at] || blank[at + b.text.length - 1])) at = sourceText.indexOf(b.text, at + 1);
    if (at >= 0) blank.fill(1, at, at + b.text.length);
  }
  const text = blanked(sourceText, blank);
  const hasJsx = /<\/|\/>/.test(text);
  const pragma = /@jsx(?:Frag)?\s+([\w$.]+)/.exec(sourceText)?.[1]?.split(".")[0];
  const places = placesOf(text, imports.flatMap((b) => b.names));
  const isMember = (at: number): boolean => text[at - 1] === "." && text[at - 2] !== ".";
  for (const b of imports) {
    const unused = b.names.filter((name) => {
      if ((name === "React" && hasJsx) || name === pragma) return false;
      return places.get(name)!.every(isMember);
    });
    if (unused.length) b.info.unused = unused;
  }
}

/** A text with the signs that `blank` marks as spaces; the line breaks stay. */
function blanked(text: string, blank: Uint8Array): string {
  let out = "";
  for (let at = blank.indexOf(1), from = 0; ; at = blank.indexOf(1, from)) {
    if (at < 0) return out + text.slice(from);
    const open = blank.indexOf(0, at);
    const end = open < 0 ? text.length : open;
    out += text.slice(from, at) + text.slice(at, end).replace(/[^\n]/g, " ");
    from = end;
  }
}

/** `chain = require(…)`, `({ kickOff } = require(…))` as a statement of its own, under an `if` or in a sequence: no `const`, `let` or `var` before the name. */
const ASSIGNED_REQUIRE_RE = /(?:^|[;{(),])[ \t]*(?:[\w$]+|\{[^{}]*\})[ \t]*=[ \t]*require\b/m;

export class JavaScriptImportExportExtractor extends ImportExportExtractor {
  readonly languages: Language[] = ["typescript", "javascript"];

  // Set per extractImports() call (synchronous), consumed by collectImports.
  private mayHaveDynamicImport = true;
  /** A plugin or router loaded inline where it is registered: `register(require("./clubs"))`, `use("/api", require("./api"))`. */
  private mayRegisterRequire = false;
  /** Any `require(` (or `require (`) in the text: a nested one (`if (x) require("./y")`, inside a function) is still an import. */
  private mayHaveRequire = false;
  /** A `require` may be assigned to a variable declared before (`chain = require("./chain")`). */
  private mayAssignRequire = false;

  /** Each static import's local bindings and the statement's text range, for the unused check. */
  private bindings: ImportBindings[] = [];

  extractImports(tree: Tree, sourceText: string, opts: { embedded?: boolean } = {}): ImportInfo[] {
    this.mayHaveDynamicImport = sourceText.includes("import(");
    this.mayHaveRequire = /\brequire\s*\(/.test(sourceText);
    this.mayAssignRequire = this.mayHaveRequire && ASSIGNED_REQUIRE_RE.test(sourceText);
    this.mayRegisterRequire = this.mayHaveRequire && /\.(?:register|use)\s*\(/.test(sourceText);
    this.bindings = [];
    const imports = stripInlineLoaders(super.extractImports(tree, sourceText, opts));
    // `/// <reference path="./types.ts" />`: a file the compiler loads with this one.
    if (sourceText.includes("<reference")) {
      for (const m of sourceText.matchAll(/^[ \t]*\/\/\/\s*<reference\s+path\s*=\s*["']([^"']+)["']/gm)) {
        imports.push({ source: /^[./]/.test(m[1]!) ? m[1]! : `./${m[1]}`, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: sourceText.slice(0, m.index).split("\n").length });
      }
    }
    // Scripts it starts as processes (`fork("./worker.js")`): run, not loaded.
    imports.push(...spawnImports(sourceText, "js"));
    // A static import whose names the module never reads while it loads cannot fail the importer's load.
    const statics = this.bindings.filter((b) => !b.info.isType && !b.info.dynamic);
    if (statics.length) {
      const reads = jsLoadTimeNames(tree.rootNode);
      for (const b of statics) if (!b.names.some((n) => reads.has(n))) b.info.lateReads = true;
    }
    // A template beside the script (Vue, Svelte) uses imports the script never mentions.
    if (!opts.embedded && this.bindings.length) markUnusedBindings(sourceText, this.bindings);
    this.bindings = [];
    return imports;
  }

  protected collectImports(node: Node, imports: ImportInfo[]): void {
    for (const child of node.children) {

      // Static: import ... from "module"
      if (child.type === "import_statement") {
        // TypeScript's `import club = require("./club")`: the module under one name, as `const club = require(…)`.
        const required = child.namedChildren.find((c) => c.type === "import_require_clause");
        if (required) {
          const id = required.namedChildren.find((c) => c.type === "identifier");
          const str = required.namedChildren.find((c) => c.type === "string");
          if (id && str) {
            imports.push({ source: stripQuotes(str.text), specifiers: [id.text], isDefault: true, isNamespace: false, isType: false, line: child.startPosition.row + 1, commonJs: true });
          }
          continue;
        }
        const info = this.parseImportStatement(child);
        imports.push(info);
        const names = localBindings(child);
        if (names.length) this.bindings.push({ info, names, row: child.startPosition.row, text: child.text });
        continue;
      }

      // require() calls: const x = require("module")
      if (
        child.type === "lexical_declaration" ||
        child.type === "variable_declaration"
      ) {
        this.extractRequireCalls(child, imports);
        continue;
      }

      // expression_statement can contain a bare require()
      if (child.type === "expression_statement") {
        const expr = child.child(0);
        if (expr) this.extractCallImports(expr, imports, child.startPosition.row + 1);
      }
    }

    // Dynamic import("…") can appear anywhere, not just as a top-level
    // statement — most commonly a lazy-loaded route component
    // (`{ component: () => import("./main.vue") }`), `await import(...)`, or a
    // conditional import. Walk the whole subtree so these still register as
    // import edges to the lazily-loaded module. The substring gate skips the
    // walk for the common case of a file with no `import(` at all.
    if (this.mayHaveDynamicImport) this.collectDynamicImports(node, imports);
    if (this.mayRegisterRequire) this.collectRegisteredRequires(node, imports);
    if (this.mayHaveRequire) {
      // Source → whether a load-time import of it is recorded already.
      const seen = new Map<string, boolean>();
      for (const imp of imports) if (!imp.dynamic || !seen.has(imp.source)) seen.set(imp.source, !imp.dynamic);
      const bound: ImportInfo[] = [];
      this.collectNestedRequires(node, imports, seen, null, bound);
      dropScopeTwins(bound);
      if (this.mayAssignRequire && node.type === "program") {
        for (const { assign, binding } of assignedRequires(node)) {
          const { source, specifiers, isDefault, aliases } = binding;
          const known = imports.find((i) => i.source === source && i.commonJs && i.specifiers.length === 0);
          const row: ImportInfo = known ?? { source, specifiers, isDefault, isNamespace: false, isType: false, line: assign.startPosition.row + 1, commonJs: true, ...(enclosingFunctionNode(assign) ? { dynamic: true as const } : {}) };
          Object.assign(row, { specifiers, isDefault, ...(Object.keys(aliases).length > 0 ? { aliases } : {}) });
          if (!known) imports.push(row);
        }
      }
    }
  }

  /**
   * Every other `require("module")`: under a condition (`if (parentPort) require("./worker")`),
   * inside a function, or chained (`require("./x").setup()`). A module already imported is not
   * recorded again. Inside a function the module loads when the function runs, not with the
   * file — `dynamic`, as a lazy `import()` is, so no cycle it closes is a load-order cycle. The names a
   * function binds to it (`const { kickOff } = require("./match")`, kept in `bound`) are that function's alone
   * (`ImportInfo.scope`), so each such statement is a row of its own.
   */
  private collectNestedRequires(root: Node, imports: ImportInfo[], seen: Map<string, boolean>, outer: Node | null, bound: ImportInfo[]): void {
    // Each node with the function it stands in.
    const open: [Node, Node | null][] = [[root, outer]];
    for (let next = open.pop(); next; next = open.pop()) {
      const [node, fn] = next;
      const inFunction = fn !== null;
      const own = fn && node.type === "variable_declarator" ? localRequireBinding(node) : null;
      if (own) {
        if (!seen.has(own.source)) seen.set(own.source, false);
        const { source, specifiers, isDefault, aliases } = own;
        const info: ImportInfo = { source, specifiers, isDefault, isNamespace: false, isType: false, line: node.startPosition.row + 1, commonJs: true, dynamic: true, scope: bindingScope(node, fn!) };
        if (Object.keys(aliases).length > 0) info.aliases = aliases;
        imports.push(info);
        bound.push(info);
        // A default of the pattern may load another module (`const { kickOff = require("./training").kickOff } = require("./match")`).
        const pattern = node.childForFieldName("name");
        if (pattern) open.push([pattern, fn]);
        continue;
      }
      const source = requiredSource(node);
      if (source !== null) {
        const known = seen.get(source);
        if (known === undefined || (!known && !inFunction)) {
          seen.set(source, !inFunction);
          imports.push({ source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: node.startPosition.row + 1, commonJs: true, ...(inFunction ? { dynamic: true as const } : {}) });
        }
      }
      const inner = FUNCTION_NODE.test(node.type) ? node : fn;
      for (let i = node.namedChildCount - 1; i >= 0; i--) open.push([node.namedChildren[i]!, inner]);
    }
  }

  /**
   * `fastify.register(require("./clubs"), { prefix })`, `server.register({ plugin: require("./players") })`,
   * `app.use("/api", require("./routes/api"))`: the module is loaded where it is registered, with no
   * binding — an import with no specifiers, which the router mount pass resolves by its source.
   */
  private collectRegisteredRequires(node: Node, imports: ImportInfo[]): void {
    if (node.type === "call_expression") {
      const callee = node.childForFieldName("function");
      const method = callee?.type === "member_expression" ? callee.childForFieldName("property")?.text : undefined;
      if (method === "register" || method === "use") {
        const visit = (arg: Node, depth: number): void => {
          const source = requiredSource(arg);
          if (source !== null) {
            imports.push({ source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: arg.startPosition.row + 1, commonJs: true });
          } else if (depth < 2 && (arg.type === "object" || arg.type === "array")) {
            for (const child of arg.namedChildren) visit(child.type === "pair" ? child.childForFieldName("value") ?? child : child, depth + 1);
          }
        };
        for (const arg of node.childForFieldName("arguments")?.namedChildren ?? []) visit(arg, 0);
      }
    }
    for (const child of node.namedChildren) this.collectRegisteredRequires(child, imports);
  }

  /**
   * Collect every dynamic `import("module")` call in the subtree, and each place a module loader's
   * result is bound (`const club = await loadClub()`, `loadClub().then((club) => …)`: `loaders`, the file's
   * `moduleLoaders`) — the module under that name, as `const club = await import("./club")` binds it.
   */
  private collectDynamicImports(root: Node, imports: ImportInfo[]): void {
    const loaders = moduleLoaders(root.tree.rootNode);
    for (const node of root.descendantsOfType("call_expression")) {
      const callee = node.childForFieldName("function");
      const loaded = loaders.size > 0 && callee?.type === "identifier" ? loaders.get(callee.text) : undefined;
      const names = loaded !== undefined ? loaderBindings(node) : null;
      if (loaded !== undefined && names) {
        imports.push({
          source: loaded,
          specifiers: names.specifiers,
          isDefault: false,
          isNamespace: names.isNamespace,
          isType: false,
          line: node.startPosition.row + 1,
          dynamic: true,
          ...(Object.keys(names.aliases).length > 0 ? { aliases: names.aliases } : {}),
        });
      }
      if (callee && callee.type === "import") {
        const args = node.childForFieldName("arguments");
        const firstArg = args?.child(1);
        if (firstArg && firstArg.type === "string") {
          // `const ClubPage = lazy(() => import("./ClubPage"))`: the name binds the module's default export.
          const bound = lazyBinding(node);
          // `const { f: g } = await import("./x")`, `import("./x").then(({ f }) => …)`, `const m = await import("./x")`:
          // the names the module's members are bound to.
          const names = bound ? null : dynamicBindings(node);
          imports.push({
            source: stripQuotes(firstArg.text),
            specifiers: bound ? [bound] : names?.specifiers ?? [],
            isDefault: !!bound,
            isNamespace: !!names?.isNamespace,
            isType: false,
            line: node.startPosition.row + 1,
            dynamic: true,
            ...(names && Object.keys(names.aliases).length > 0 ? { aliases: names.aliases } : {}),
          });
        }
      }
    }
  }

  private parseImportStatement(node: Node): ImportInfo {
    const source = node.childForFieldName("source");
    const sourceText = source ? stripQuotes(source.text) : "";

    // Detect type-only imports: `import type { Foo } from ...`
    let isType = false;
    const kids = node.children;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i]!;
      if (child.type === "type" || child.text === "type") {
        // Check if "type" keyword appears before the import clause
        const next = kids[i + 1];
        if (next && (next.type === "import_clause" || next.type === "named_imports")) {
          isType = true;
        }
        break;
      }
    }

    const info: ImportInfo = {
      source: sourceText,
      specifiers: [],
      isDefault: false,
      isNamespace: false,
      isType,
      line: node.startPosition.row + 1,
    };

    for (const part of node.children) {

      if (part.type === "import_clause") {
        for (const clause of part.children) {
          if (clause.type === "identifier") {
            info.isDefault = true;
            info.specifiers.push(clause.text);
          } else if (clause.type === "named_imports") {
            for (const spec of clause.children) {
              if (spec.type === "import_specifier") {
                const originalName = spec.childForFieldName("name")?.text ?? spec.text;
                const alias = spec.childForFieldName("alias")?.text;
                // The local name is what the file calls; the module defines the original.
                info.specifiers.push(alias ?? originalName);
                if (alias && alias !== originalName) (info.aliases ??= {})[alias] = originalName;
              }
            }
          } else if (clause.type === "namespace_import") {
            info.isNamespace = true;
            // Children are: `*`, `as`, identifier. Pick the trailing
            // identifier — `child(1)` returns the `as` keyword.
            let alias: Node | null = clause.childForFieldName("alias");
            if (!alias) {
              const kids = clause.children;
              for (let m = kids.length - 1; m >= 0; m--) {
                const c = kids[m]!;
                if (c.type === "identifier") { alias = c; break; }
              }
            }
            if (alias) info.specifiers.push(alias.text);
          }
        }
      }
    }

    // Side-effect import: `import "module"` — no clause, no specifiers
    return info;
  }

  /** Extract require("module") from variable declarations */
  private extractRequireCalls(declNode: Node, imports: ImportInfo[]): void {
    for (const decl of declNode.children) {
      if (decl.type !== "variable_declarator") continue;

      const name = decl.childForFieldName("name");
      let value = decl.childForFieldName("value");
      // `const relegate = require("./clubs").relegateClub`: the module's `relegateClub`, bound as `relegate`.
      const member = value?.type === "member_expression" && name?.type === "identifier" ? value.childForFieldName("property")?.text : undefined;
      if (member) {
        const required = value!.childForFieldName("object");
        const source = required ? requiredSource(required) : null;
        if (source !== null) {
          // `require("./x").default` is the module's default export.
          const isDefault = member === "default";
          imports.push({
            source,
            specifiers: [name!.text],
            isDefault,
            isNamespace: false,
            isType: false,
            line: declNode.startPosition.row + 1,
            commonJs: true,
            ...(!isDefault && member !== name!.text ? { aliases: { [name!.text]: member } } : {}),
          });
        }
        continue;
      }
      if (!value || value.type !== "call_expression") continue;

      const callee = value.childForFieldName("function");
      if (callee?.text !== "require") continue;

      const args = value.childForFieldName("arguments");
      if (!args || args.childCount < 2) continue;

      const firstArg = args.child(1);
      if (!firstArg || firstArg.type !== "string") continue;

      const source = stripQuotes(firstArg.text);
      const specifiers: string[] = [];
      let aliases: Record<string, string> | undefined;
      let isDefault = false;
      let isNamespace = false;

      if (name) {
        if (name.type === "identifier") {
          // const foo = require("bar") — default-like import
          specifiers.push(name.text);
          isDefault = true;
        } else if (name.type === "object_pattern") {
          // const { a, b } = require("bar") — destructured
          for (const prop of name.children) {
            if (prop.type === "shorthand_property_identifier_pattern" || prop.type === "identifier") {
              specifiers.push(prop.text);
            } else if (prop.type === "pair_pattern") {
              // `const { getClub: fetchClub } = require("./api")`: `fetchClub` is the module's `getClub`.
              const alias = prop.childForFieldName("value");
              const key = prop.childForFieldName("key");
              specifiers.push(alias?.text ?? prop.text);
              if (alias?.type === "identifier" && key?.type === "property_identifier" && key.text !== alias.text) (aliases ??= {})[alias.text] = key.text;
            }
          }
        }
      }

      imports.push({
        source,
        specifiers,
        isDefault,
        isNamespace,
        isType: false,
        line: declNode.startPosition.row + 1,
        commonJs: true,
        ...(aliases ? { aliases } : {}),
      });
    }
  }

  /** Extract a bare top-level require("module") expression statement. */
  private extractCallImports(node: Node, imports: ImportInfo[], line: number): void {
    if (node.type !== "call_expression") return;

    const callee = node.childForFieldName("function");
    if (!callee) return;

    // Dynamic import() is handled separately by collectDynamicImports (it can be
    // nested arbitrarily); here we only catch a standalone require("module").
    if (callee.text === "require") {
      const args = node.childForFieldName("arguments");
      if (!args || args.childCount < 2) return;

      const firstArg = args.child(1);
      if (!firstArg || firstArg.type !== "string") return;

      imports.push({
        source: stripQuotes(firstArg.text),
        specifiers: [],
        isDefault: false,
        isNamespace: false,
        isType: false,
        line,
        commonJs: true,
      });
    }
  }

  protected collectExports(node: Node, exports: ExportInfo[]): void {
    for (const child of node.children) {
      // CommonJS `module.exports = function kickoff() {…}` / `module.exports = kickoff`: the
      // module's default, as `export default kickoff` — what `const k = require("./kickoff")` binds.
      if (child.type === "expression_statement") {
        const own = cjsDefault(child.namedChild(0));
        if (own) exports.push({ name: "default", kind: "default", line: child.startPosition.row + 1, ...own });
        // `module.exports = { build }`: a CommonJS barrel's names, each the `const { build } = require(...)` it forwards.
        else cjsBarrelExports(child.namedChild(0), node, child.startPosition.row + 1, exports);
        continue;
      }
      if (child.type !== "export_statement") continue;
      const line = child.startPosition.row + 1;
      const kids = child.children;

      // `export default …`, and TS's `export = …`. Read off the keyword token —
      // the statement's text contains "default" whenever a name does
      // (`export const defaultOptions`), which used to make those "default".
      if (kids.some((k) => k.type === "default" || k.type === "=")) {
        // The module's own name for it: `export default Club;`, `export default class Club …`.
        const raw = child.childForFieldName("value") ?? child.childForFieldName("declaration");
        // `export default Club as unknown as FC`: the value typed.
        const value = raw ? peelTypes(raw) : raw;
        const aliasOf = (name: string): Node | null => constantInitializer(node, name);
        const local = value?.type === "identifier" ? wrappedAlias(value.text, aliasOf) : value && /^(?:class|function_declaration|abstract_class_declaration|class_declaration)$/.test(value.type) ? value.childForFieldName("name")?.text
          // `export default memo(function FancyBadge() {…})`, `export default observer(Garage)`, `withRouter(Garage)`, `connect(map)(Garage)`: what the wrapper is handed.
          : value ? wrappedDefaultName(value, aliasOf) ?? lazyDefaultOf(value) ?? undefined : undefined;
        // `export default new Agents()`: the module's default is an instance of its class.
        const instanceOf = value?.type === "new_expression" ? value.childForFieldName("constructor") : null;
        // `const gateway = new Proxy(ClubApi(), …); export default gateway`: the module's default is a factory's result.
        const factory = value?.type === "identifier" ? factoryResultOf(topLevelInitializer(node, value.text)) : factoryResultOf(value);
        // `export default page => endPoints[page]`: an anonymous lookup into the module's table.
        const entryOf = value && !local ? defaultTableEntry(value) : null;
        exports.push({
          name: "default", kind: "default", line,
          ...(local ? { sourceName: local } : {}),
          ...(instanceOf?.type === "identifier" ? { instanceOf: instanceOf.text } : {}),
          ...(factory ? { factoryOf: factory } : {}),
          ...(entryOf ? { returnsEntryOf: entryOf } : {}),
        });
        continue;
      }

      const declaration = child.childForFieldName("declaration");
      if (declaration) {
        const kind = this.getDeclarationKind(declaration);
        const declared = declaredNames(declaration);
        // `export const gateway = ClubApi()`: one declarator, a factory's result.
        const factory = kind === "variable" && declared.length === 1 ? factoryResultOf(topLevelInitializer(node, declared[0]!)) : null;
        for (const name of declared) exports.push({ name, kind, line, ...(factory ? { factoryOf: factory } : {}) });
      }

      // Re-exports carry the module they forward from, so a reader can follow
      // a barrel (`export { x } from "./x"`, `export * from "./y"`) to the file
      // that declares the name. A local `export { x }` has no source.
      const sourceNode = child.childForFieldName("source");
      const source = sourceNode ? stripQuotes(sourceNode.text) : undefined;
      for (const part of kids) {
        if (part.type === "export_clause") {
          const specs = part.children;
          for (let i = 0; i < specs.length; i++) {
            const spec = specs[i]!;
            if (spec.type !== "export_specifier") continue;
            const original = spec.childForFieldName("name")?.text ?? spec.text;
            // A reserved word as the exported name (`export { del as delete }`) parses
            // as an ERROR node after the specifier; its last token is the name.
            const next = specs[i + 1];
            const reserved = next?.type === "ERROR" && next.childCount === 2 && next.child(0)?.type === "as" ? next.child(1)?.text : undefined;
            const alias = spec.childForFieldName("alias")?.text ?? reserved;
            const info: ExportInfo = { name: alias ?? original, kind: "re-export", line };
            if (source !== undefined) info.source = source;
            if (alias && alias !== original) {
              if (source !== undefined) info.sourceName = original;
              // `const Wrapped = memo(Club); export { Wrapped as default }`: the default is the component the wrapper is handed.
              else if (alias === "default") info.sourceName = wrappedAlias(original, (n) => constantInitializer(node, n));
              // `const Wired = connect(map)(Club); export { Wired as Club }`: what an importer gets runs the module's own `Club`, so no other name is stated.
              else if (!madeFrom(node, original, alias)) info.sourceName = original;
            }
            exports.push(info);
          }
        } else if (part.type === "namespace_export" && source !== undefined) {
          // export * as ns from "./y" — `ns` stands for the whole module.
          const id = [...part.children].reverse().find((c) => c.type === "identifier" || c.type === "string");
          if (id) exports.push({ name: stripQuotes(id.text), kind: "re-export", line, source, sourceName: "*" });
        } else if (part.type === "*" && source !== undefined) {
          exports.push({ name: "*", kind: "re-export", line, source });
        }
      }
    }
  }

  private getDeclarationKind(declaration: Node): ExportInfo["kind"] {
    // `export const f = () => …` declares a function under a variable.
    if (declaration.type === "lexical_declaration" || declaration.type === "variable_declaration") {
      const declarators = declaration.children.filter((c) => c.type === "variable_declarator");
      const value = declarators.length === 1 ? declarators[0]!.childForFieldName("value") : null;
      return value && FUNCTION_VALUE_TYPES.has(value.type) ? "function" : "variable";
    }
    if (declaration.type === "ambient_declaration") {
      const inner = declaration.namedChildren.find((c) => c.type !== "comment");
      return inner ? this.getDeclarationKind(inner) : "variable";
    }
    switch (declaration.type) {
      case "function_declaration":
      case "generator_function_declaration":
      case "function_signature":
      case "arrow_function":
        return "function";
      case "class_declaration":
      case "abstract_class_declaration":
        return "class";
      case "type_alias_declaration":
        return "type";
      case "interface_declaration":
        return "interface";
      case "enum_declaration":
        return "enum";
      default:
        return "variable";
    }
  }
}

/** The lines a declarator of function `fn` binds its names in: the function's for a `var` or in its own body, else its block's. */
function bindingScope(decl: Node, fn: Node): { line: number; endLine: number } {
  const statement = decl.parent;
  const block = statement?.type === "lexical_declaration" ? statement.parent : null;
  const at = block?.type === "statement_block" && block.parent?.id !== fn.id ? block : fn;
  return { line: at.startPosition.row + 1, endLine: at.endPosition.row + 1 };
}

/**
 * Scopes are lines: two rows of one scope that bind one name to different modules cannot be told apart, whether two
 * functions written on one line (a minified file) or two branches of one `var`
 * (`if (x) { var m = require("./match") } else { var m = require("./training") }`), so neither keeps the name.
 */
function dropScopeTwins(bound: readonly ImportInfo[]): void {
  const sources = new Map<string, string | null>();
  const key = (imp: ImportInfo, name: string): string => `${imp.scope!.line}:${imp.scope!.endLine}\0${name}`;
  for (const imp of bound) for (const name of imp.specifiers) {
    const known = sources.get(key(imp, name));
    const from = `${imp.source}\0${ownValue(imp.aliases, name) ?? (imp.isDefault ? "" : name)}`;
    sources.set(key(imp, name), known === undefined || known === from ? from : null);
  }
  for (const imp of bound) imp.specifiers = imp.specifiers.filter((name) => sources.get(key(imp, name)) !== null);
}

/**
 * The default `module.exports = value` states: `function kickoff() {…}`, `class Kickoff {…}` and `kickoff` under that
 * name, a function without one (`async (req, res) => …`, `withAuth(async (req, res) => …)`) as the row alone. Null for
 * anything else, an object's names above all (`cjsBarrelExports`).
 */
function cjsDefault(assign: Node | null): { sourceName?: string } | null {
  const exported = commonJsExport(assign);
  if (!exported || exported.name !== null) return null;
  const { value } = exported;
  const name = value.type === "identifier" ? value.text
    : value.type === "function_expression" || value.type === "class" ? value.childForFieldName("name")?.text : undefined;
  if (name) return { sourceName: name };
  return exportedFunction(value) ? {} : null;
}

/**
 * CommonJS barrel re-exports over names the file binds from a `require`
 * (`const { build } = require("./thing")`, `const maker = require("./maker")`):
 * `module.exports = { build, forge: maker }` and `exports.build = build` /
 * `module.exports.build = build`. Each is a `re-export` row without a source,
 * which the linker follows through the import, as `export { build }`.
 *
 * `module.exports = { build, forge: maker }` and `exports.build = build` / `module.exports.build = build` over names
 * the file binds from `require` (`const { build } = require('./thing')`, `const maker = require('./maker')`) state
 * each as a source-less `re-export` that the linker's `forwardedDefinition` follows through the import like
 * `export { build }`. A class or function the file declares itself is stated only under another name
 * (`module.exports = { winger: Winger }`), as `export { Winger as winger }`: under its own name it is no barrel
 * entry. A default import's reference row names the
 * default export; `export { default as x } from`, sourceless re-exports and `export * as ns` lead to the definition
 * the same way.
 */
function cjsBarrelExports(assign: Node | null, program: Node, line: number, exports: ExportInfo[]): void {
  const exported = commonJsExport(assign);
  if (!exported) return;
  const { required, declared } = moduleNames(program);
  if (required.size === 0 && declared.size === 0) return;
  const state = (name: string, value: Node | null): void => {
    const local = value?.type === "identifier" ? value.text : null;
    const forwards = local !== null && (required.has(local) || (name !== local && declared.has(local)));
    if (forwards || (value && declared.has(name) && standsForAnother(value, name, program, required))) {
      exports.push({ name, kind: "re-export", line, ...(name !== value!.text ? { sourceName: value!.text } : {}) });
    }
  };
  // `exports.build = build` / `module.exports.build = build`
  if (exported.name !== null) return state(exported.name, exported.value);
  if (exported.value.type !== "object") return;
  for (const p of exported.value.namedChildren) {
    if (p.type === "shorthand_property_identifier") {
      if (required.has(p.text)) exports.push({ name: p.text, kind: "re-export", line });
    } else if (p.type === "pair") {
      const key = p.childForFieldName("key");
      if (key?.type === "property_identifier" || key?.type === "string") state(stripQuotes(key.text), p.childForFieldName("value"));
    }
  }
}

/**
 * Whether a value exported as `name` is surely not the module's own private `name`: a member of a required module
 * (`{ begin: chain.beginChain }`) or a constant not made from it (`const wired = wrap(other); … { begin: wired }`). The
 * row then names the value as written, so an importer's `begin()` is no call of the private one.
 */
function standsForAnother(value: Node, name: string, program: Node, required: ReadonlySet<string>): boolean {
  if (value.type === "member_expression") {
    const head = value.childForFieldName("object");
    return head?.type === "identifier" && required.has(head.text) && head.text !== name;
  }
  return value.type === "identifier" && value.text !== name && constantInitializer(program, value.text) !== null && !madeFrom(program, value.text, name);
}

interface ModuleNames { required: Set<string>; declared: Set<string> }
const moduleNamesOf = new WeakMap<Node["tree"], ModuleNames>();

/** The names bound at module scope from a `require(…)`, and those of the classes and functions declared there; read once per file. */
function moduleNames(program: Node): ModuleNames {
  const hit = moduleNamesOf.get(program.tree);
  if (hit) return hit;
  const required = new Set<string>();
  const declared = new Set<string>();
  moduleNamesOf.set(program.tree, { required, declared });
  for (const stmt of program.children) {
    if (/^(?:class|function|generator_function)_declaration$/.test(stmt.type)) {
      const name = stmt.childForFieldName("name")?.text;
      if (name) declared.add(name);
      continue;
    }
    if (stmt.type !== "lexical_declaration" && stmt.type !== "variable_declaration") continue;
    for (const d of stmt.children) {
      const init = d.type === "variable_declarator" ? d.childForFieldName("value") : null;
      if (!init) continue;
      const target = d.childForFieldName("name");
      if (target?.type === "identifier" && /^(?:arrow_function|function_expression|generator_function|class)$/.test(init.type)) declared.add(target.text);
      if (!requiredSource(init)) continue;
      if (target?.type === "identifier") required.add(target.text);
      else if (target?.type === "object_pattern") for (const n of patternBindings(target).specifiers) required.add(n);
    }
  }
  return { required, declared };
}

/**
 * webpack inline loaders: `'babel-loader!./helper'`, `'!!style-loader!css-loader?modules!./helper'`. The module is
 * what follows the last `!`, without a `?query`; a specifier that is only loaders (`'raw-loader!'`) names no file
 * and is dropped. When the text before the last `!` is a path (starts with `./`, `../` or `/`, or ends in a file
 * extension) the `!` is a SystemJS plugin suffix (`./club.css!text`): the path is the module. The rows keep their identity, so the unused-binding check still sees them.
 */
function stripInlineLoaders(imports: ImportInfo[]): ImportInfo[] {
  if (!imports.some((i) => i.source.includes("!"))) return imports;
  const out: ImportInfo[] = [];
  for (const imp of imports) {
    const bang = imp.source.lastIndexOf("!");
    if (bang < 0) { out.push(imp); continue; }
    const head = imp.source.slice(0, bang).replace(/\?.*$/s, "");
    // A path before the `!` is a SystemJS/jspm plugin suffix (`./club.css!text`, `./crest.css!`), not a loader chain.
    if (/^\.{0,2}\//.test(head) || /\.[A-Za-z0-9]+$/.test(head)) {
      imp.source = head;
      out.push(imp);
      continue;
    }
    const file = imp.source.slice(bang + 1).replace(/\?.*$/s, "");
    if (!file) continue;
    imp.source = file;
    out.push(imp);
  }
  return out;
}

/**
 * What a declarator binds to a module it loads: the whole of it (`const match = require("./match")`), its members
 * (`const { kickOff: start } = require("./match")`) or one (`const start = require("./match").kickOff`). Null for any
 * other declarator, and for a pattern that binds no member by name.
 */
function requireBinding(decl: Node): RequireBinding | null {
  return requiredAs(decl.childForFieldName("name"), decl.childForFieldName("value"));
}

interface RequireBinding { source: string; specifiers: string[]; isDefault: boolean; aliases: Record<string, string> }

/** `requireBinding` of a target and its value: a declarator's, or an assignment's two sides. */
function requiredAs(name: Node | null, value: Node | null): RequireBinding | null {
  if (!name || !value) return null;
  if (value.type === "member_expression" && name.type === "identifier") {
    const object = value.childForFieldName("object");
    const source = object ? requiredSource(object) : null;
    const member = value.childForFieldName("property")?.text;
    if (source === null || !member) return null;
    // `require("./x").default` is the module's default export.
    return { source, specifiers: [name.text], isDefault: member === "default", aliases: member === "default" || member === name.text ? {} : { [name.text]: member } };
  }
  const source = requiredSource(value);
  if (source === null) return null;
  if (name.type === "identifier") return { source, specifiers: [name.text], isDefault: true, aliases: {} };
  if (name.type !== "object_pattern") return null;
  const bound = patternBindings(name);
  if (bound.specifiers.length === 0) return null;
  const aliases = Object.fromEntries(Object.entries(bound.aliases).filter(([local, exported]) => local !== exported));
  return { source, specifiers: bound.specifiers, isDefault: false, aliases };
}

/**
 * `requireBinding` of a declarator inside a function, whose names are that function's (`ImportInfo.scope`). Null at the
 * module's own level, and in a bundle's module (`bundledRequire`).
 */
export function localRequireBinding(decl: Node): RequireBinding | null {
  const own = requireBinding(decl);
  return own && enclosingFunctionNode(decl) && !bundledRequire(decl) ? own : null;
}

/** What an unset variable is declared or reset with. */
const UNSET: ReadonlySet<string> = new Set(["null", "undefined", "void 0"]);

/**
 * The modules the program's variables are given by assignment (`let chain; … chain = require("./chain");`,
 * `({ kickOff } = require("./match"))`, also inside a `try` or a function that loads it late), each with its assignment.
 * Only a variable the module declares once without a value and assigns nothing but that one module (or
 * null / undefined): any other write leaves the name undecided, and so does a parameter or nearer variable of the name
 * anywhere in the file, since the row binds it file-wide.
 */
function assignedRequires(program: Node): readonly AssignedRequire[] {
  let out = assignedRequiresOf.get(program.tree);
  if (!out) assignedRequiresOf.set(program.tree, (out = readAssignedRequires(program)));
  return out;
}

interface AssignedRequire { assign: Node; binding: RequireBinding }
const assignedRequiresOf = new WeakMap<Node["tree"], readonly AssignedRequire[]>();

/** The names `assignedRequires` reads as imports: a call of one runs the module, not a value the variable holds. */
export function assignedRequireNames(program: Node): string[] {
  return assignedRequires(program).flatMap((r) => r.binding.specifiers);
}

function readAssignedRequires(program: Node): AssignedRequire[] {
  const writes = program.descendantsOfType(["assignment_expression", "augmented_assignment_expression", "update_expression", "for_in_statement"]) as Node[];
  const given = writes.flatMap((assign) => {
    const binding = assign.type === "assignment_expression" ? requiredAs(assign.childForFieldName("left"), assign.childForFieldName("right")) : null;
    return binding && !bundledRequire(assign) ? [{ assign, binding }] : [];
  });
  if (given.length === 0) return [];
  const unset = new Map<string, number>();
  for (const stmt of program.namedChildren) {
    if (stmt.type !== "lexical_declaration" && stmt.type !== "variable_declaration") continue;
    for (const d of stmt.namedChildren) {
      const name = d.type === "variable_declarator" ? d.childForFieldName("name") : null;
      if (name?.type !== "identifier") continue;
      const value = d.childForFieldName("value");
      unset.set(name.text, !value || UNSET.has(value.text) ? (unset.get(name.text) ?? 0) + 1 : 2);
    }
  }
  const bindings = new Map(given.map((g) => [g.assign.id, g.binding]));
  // The writes of each name; `chain.ready = true` writes a member, not the name.
  const writesOf = new Map<string, Node[]>();
  for (const w of writes) {
    const left = w.childForFieldName("left") ?? w.childForFieldName("argument");
    if (!left || left.type === "member_expression" || left.type === "subscript_expression") continue;
    for (const name of new Set(left.text.match(/[\w$]+/g))) {
      if (unset.get(name) === 1) (writesOf.get(name) ?? writesOf.set(name, []).get(name)!).push(w);
    }
  }
  const from = (b: RequireBinding, name: string): string => `${b.source}\0${ownValue(b.aliases, name) ?? (b.isDefault ? "" : name)}`;
  const names = new Set(given.flatMap((g) => g.binding.specifiers));
  const nearer = new Set<string>();
  for (const id of program.descendantsOfType(["identifier", "shorthand_property_identifier_pattern"])) {
    if (id && names.has(id.text) && !nearer.has(id.text) && boundBelowModuleAt(id, id.text)) nearer.add(id.text);
  }
  // One verdict per name: its requires agree with each other, or none of them counts.
  const verdicts = new Map<string, boolean>();
  const settled = (name: string, binding: RequireBinding): boolean => {
    let verdict = verdicts.get(name);
    if (verdict === undefined) verdicts.set(name, (verdict = agreed(name, binding)));
    return verdict;
  };
  const agreed = (name: string, binding: RequireBinding): boolean => unset.get(name) === 1 && !nearer.has(name) && (writesOf.get(name) ?? []).every((w) => {
    if (w.type !== "assignment_expression" || bindingScopeAt(w, name) !== "module") return false;
    const other = bindings.get(w.id);
    return other ? from(other, name) === from(binding, name) : w.childForFieldName("left")?.type === "identifier" && UNSET.has(w.childForFieldName("right")?.text ?? "");
  });
  const out: AssignedRequire[] = [];
  const stated = new Set<string>();
  for (const { assign, binding } of given) {
    const specifiers = binding.specifiers.filter((name) => !stated.has(name) && settled(name, binding));
    for (const name of specifiers) stated.add(name);
    const aliases = Object.fromEntries(Object.entries(binding.aliases).filter(([local]) => specifiers.includes(local)));
    if (specifiers.length > 0) out.push({ assign, binding: { ...binding, specifiers, aliases } });
  }
  return out;
}

/**
 * True where `require` at `node` is a bundle's loader: the parameter of a module function the bundle holds under an id
 * (`define("league/match", [...], function (require, exports) {…})`) or in its table (`{ 1: [function (require) {…}] }`).
 * Its paths are relative to that id, mostly naming another module of the same file, never to the file. A lone
 * `define(function (require) {…})` has the file's own place.
 */
function bundledRequire(node: Node): boolean {
  for (let fn = enclosingFunctionNode(node); fn; fn = enclosingFunctionNode(fn)) {
    if (!paramNames(fn).includes("require")) continue;
    const holder = fn.parent;
    if (holder?.type === "array" || holder?.type === "pair") return true;
    return holder?.type === "arguments" && holder.namedChildren[0]?.type === "string";
  }
  return false;
}

/** `require("./x")` → `./x`; anything else → null. */
export function requiredSource(node: Node): string | null {
  if (node.type !== "call_expression" || node.childForFieldName("function")?.text !== "require") return null;
  const args = node.childForFieldName("arguments")?.namedChildren ?? [];
  return args.length === 1 && args[0]!.type === "string" ? stripQuotes(args[0]!.text) : null;
}

/** The local names a pattern binds, each with the name the module declares (`{ f: g }` -> g, f). */
function patternBindings(pattern: Node): { specifiers: string[]; aliases: Record<string, string> } {
  const specifiers: string[] = [];
  const aliases: Record<string, string> = {};
  for (const p of pattern.namedChildren) {
    if (p.type === "shorthand_property_identifier_pattern") specifiers.push(p.text);
    else if (p.type === "object_assignment_pattern") {
      const left = p.childForFieldName("left");
      if (left?.type === "shorthand_property_identifier_pattern") specifiers.push(left.text);
    } else if (p.type === "pair_pattern") {
      const key = p.childForFieldName("key");
      const value = p.childForFieldName("value");
      if (value?.type === "identifier" && key && (key.type === "property_identifier" || key.type === "string")) {
        specifiers.push(value.text);
        aliases[value.text] = stripQuotes(key.text);
      }
    }
  }
  return { specifiers, aliases };
}

/**
 * What a dynamic `import("./x")` binds where it stands: `const { f: g } = await import("./x")` (names),
 * `import("./x").then(({ f }) => …)` (the callback's first parameter), or the whole module under one name
 * (`const m = await import("./x")`, `.then((m) => …)`). Null when it is not bound.
 */
function dynamicBindings(importCall: Node): { specifiers: string[]; aliases: Record<string, string>; isNamespace: boolean } | null {
  const of = (target: Node | null | undefined) => {
    if (target?.type === "object_pattern") return { ...patternBindings(target), isNamespace: false };
    if (target?.type === "identifier") return { specifiers: [target.text], aliases: {}, isNamespace: true };
    return null;
  };
  let up: Node | null = importCall.parent;
  while (up && (up.type === "parenthesized_expression" || up.type === "await_expression")) up = up.parent;
  if (up?.type === "variable_declarator") return of(up.childForFieldName("name"));
  if (up?.type === "member_expression" && up.childForFieldName("property")?.text === "then" && up.parent?.type === "call_expression") {
    const callback = up.parent.childForFieldName("arguments")?.namedChildren[0];
    if (callback && (callback.type === "arrow_function" || callback.type === "function_expression" || callback.type === "function")) {
      const params = callback.childForFieldName("parameters") ?? callback.childForFieldName("parameter");
      const first = params?.type === "formal_parameters" ? params.namedChildren[0] : params;
      // TypeScript wraps a parameter (`(m: Squad) =>`) in `required_parameter`, the name under `pattern`.
      return of(first?.type === "required_parameter" || first?.type === "optional_parameter" ? first.childForFieldName("pattern") : first);
    }
  }
  return null;
}

/**
 * What a module loader's call binds where it stands (`moduleLoaders`): `const club = await loadClub()`,
 * `const { f } = await loadClub()`, `loadClub().then((club) => …)`. A declarator that does not await the call
 * holds the promise, which binds nothing; the call must hand the loader no arguments.
 */
function loaderBindings(call: Node): ReturnType<typeof dynamicBindings> {
  if ((call.childForFieldName("arguments")?.namedChildCount ?? 1) !== 0) return null;
  let up: Node | null = call.parent;
  let awaited = false;
  while (up && (up.type === "parenthesized_expression" || up.type === "await_expression")) {
    if (up.type === "await_expression") awaited = true;
    up = up.parent;
  }
  if (up?.type === "variable_declarator" && !awaited) return null;
  return dynamicBindings(call);
}

/** A loader that renders a module's default export once it arrives: `lazy`, `React.lazy`, `loadable`, `defineAsyncComponent`, `lazyWithRetry`. */
const LAZY_LOADER = /(?:^|\.)(?:\w*[Ll]azy\w*|loadable|\w*[Aa]sync\w*Component\w*)$/;

/**
 * The variable a dynamic import is bound to through a lazy loader —
 * `const ClubPage = lazy(() => import("./ClubPage"))`, `React.lazy(async () => { return import(…) })` —
 * or null for any other dynamic import.
 *
 * A module whose default export is an anonymous async wrapper of a dynamic import
 * (`export default defineAsyncComponent(() => import('./ClubCard.vue'))`, `createAsyncComponent(…)`, `lazy(…)`,
 * `loadable(…)`) binds the imported module under a name derived from it (`ClubCard`) and names it the default's
 * `sourceName` (`lazyBinding`/`lazyDefaultOf`); a loader name must say lazy/loadable or `…Async…Component…`.
 */
function lazyBinding(importCall: Node): string | null {
  let fn = importCall.parent;
  // `import("./x").then((m) => ({ default: m.Club }))`: the chained call stands for the import.
  while (fn?.type === "member_expression" && fn.parent?.type === "call_expression" && fn.childForFieldName("property")?.text === "then") fn = fn.parent.parent;
  while (fn && (fn.type === "parenthesized_expression" || fn.type === "await_expression")) fn = fn.parent;
  if (fn?.type === "return_statement") fn = fn.parent?.type === "statement_block" ? fn.parent.parent : null;
  if (!fn || (fn.type !== "arrow_function" && fn.type !== "function_expression" && fn.type !== "function")) return null;
  const args = fn.parent;
  const call = args?.type === "arguments" ? args.parent : null;
  if (call?.type !== "call_expression" || !LAZY_LOADER.test(call.childForFieldName("function")?.text ?? "")) return null;
  const decl = call.parent;
  // `export default defineAsyncComponent(() => import("./ClubCard.vue"))`: the module's default IS the loaded
  // component; it has no name of its own, so the import is bound under one derived from the module it loads.
  if (decl?.type === "export_statement" && decl.children.some((k) => k.type === "default")) {
    const source = importCall.childForFieldName("arguments")?.child(1);
    return source?.type === "string" ? lazyDefaultName(stripQuotes(source.text)) : null;
  }
  const name = decl?.type === "variable_declarator" ? decl.childForFieldName("name") : null;
  return name?.type === "identifier" ? name.text : null;
}

/** The local name given to the component an anonymous lazy default export loads (`./ClubCard.vue` becomes `ClubCard`). */
function lazyDefaultName(source: string): string {
  const parts = source.split("/");
  // `./ClubCard/index.vue` is named for its folder.
  const stem = (/^index\.[A-Za-z]+$/.test(parts[parts.length - 1] ?? "") && parts.length > 1 ? parts[parts.length - 2]! : parts[parts.length - 1] ?? "").replace(/\.[A-Za-z]+$/, "");
  const name = stem.replace(/(?:^|[-_.\s]+)(\w)/g, (_m, c: string) => c.toUpperCase()).replace(/\W/g, "");
  return /^[A-Za-z_$]/.test(name) ? name : "LazyDefault";
}

/** The name a default export's lazy loader call binds (`export default lazy(() => import("./ClubPage"))`), else null. */
function lazyDefaultOf(value: Node): string | null {
  if (value.type !== "call_expression" || !LAZY_LOADER.test(value.childForFieldName("function")?.text ?? "")) return null;
  const find = (n: Node, depth: number): Node | null => {
    if (n.type === "call_expression" && n.childForFieldName("function")?.type === "import") return n;
    if (depth > 6) return null;
    for (const c of n.namedChildren) {
      const hit = find(c, depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  const imp = find(value, 0);
  return imp ? lazyBinding(imp) : null;
}

/** `page => endPoints[page]`, `function (page) { return endPoints[page]; }`: the table and parameter; else null. */
function defaultTableEntry(fn: Node): { table: string; param: string } | null {
  if (fn.type !== "arrow_function" && fn.type !== "function_expression") return null;
  const params = fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter");
  const names = new Set((params?.type === "identifier" ? [params] : params?.namedChildren ?? []).map((p) => (p.type === "identifier" ? p.text : p.childForFieldName("pattern")?.text ?? "")));
  const body = fn.childForFieldName("body");
  const stmts = body?.type === "statement_block" ? body.namedChildren.filter((c) => c.type !== "comment") : null;
  const value = stmts ? (stmts.length === 1 && stmts[0]!.type === "return_statement" ? stmts[0]!.namedChild(0) : null) : body;
  return value ? tableEntry(value, names) : null;
}

interface Initializers {
  /** The top-level bindings (an `export const` too) with the value each is declared with. */
  held: Map<string, Node>;
  /** The names an assignment anywhere in the module writes; read on first use. */
  written?: Set<string>;
  /** What each binding is made from (`handedNames`); read on first use. */
  handed: Map<string, Set<string>>;
}
/** Per tree and program node, dropped with the tree: a bundle exports thousands of its bindings. */
const initializersOf = new WeakMap<Node["tree"], Map<number, Initializers>>();

function initializers(root: Node): Initializers {
  let roots = initializersOf.get(root.tree);
  if (!roots) initializersOf.set(root.tree, (roots = new Map()));
  const known = roots.get(root.id);
  if (known) return known;
  const out: Initializers = { held: new Map(), handed: new Map() };
  roots.set(root.id, out);
  for (const stmt of root.namedChildren) {
    const decl = stmt?.type === "export_statement" ? stmt.childForFieldName("declaration") : stmt;
    if (decl?.type !== "lexical_declaration" && decl?.type !== "variable_declaration") continue;
    for (const d of decl.namedChildren) {
      const name = d?.type === "variable_declarator" ? d.childForFieldName("name")?.text : undefined;
      const value = name !== undefined && !out.held.has(name) ? d!.childForFieldName("value") : null;
      if (value) out.held.set(name!, value);
    }
  }
  return out;
}

/** The initializer of the top-level `const`/`let`/`var` declaring `name` (an `export const` too), or null. */
function topLevelInitializer(root: Node, name: string): Node | null {
  return initializers(root).held.get(name) ?? null;
}

/** The initializer of a top-level binding that is never assigned again (a `const`, or a `let`/`var` nothing reassigns), or null. */
function constantInitializer(root: Node, name: string): Node | null {
  const known = initializers(root);
  const init = known.held.get(name);
  if (!init) return null;
  known.written ??= new Set(root.descendantsOfType(["assignment_expression", "augmented_assignment_expression"]).map((a) => a!.childForFieldName("left")?.text ?? ""));
  return known.written.has(name) ? null : init;
}

/** Values that are what they state, whatever they mention: a function runs under its own name, a literal is called by nobody. */
const OWN_VALUE: ReadonlySet<string> = new Set([...FUNCTION_EXPRESSIONS, "class", "object", "array", "string", "template_string", "number", "regex"]);

/**
 * The names a value may be made from: itself, or any name the expression mentions (`connect(map)(Club)`, ``styled(Club)`…` ``,
 * `begin.bind(board)`, `wrap(10, () => begin())`, `early || begin`), since what a call makes of them is not read. Not the
 * function a bare call runs outside a closure (`make(club)` is what `make` answers), nor what a callback of a curried call's
 * settings reads (`connect((s) => pick(s))(Club)` wraps `Club`), and none for a value of its own (`OWN_VALUE`).
 */
function handedNames(value: Node): Set<string> {
  const into = new Set<string>();
  const start = peelTypes(value);
  // A constant that names the function its wrapper is handed (`forge(async () => begin())`, `memo((kit) => …)`) is that function.
  if (OWN_VALUE.has(start.type) || wrappedFunction(start) || handlerOf(start, false)) return into;
  const open: { at: Node; closure: boolean; settings: boolean }[] = [{ at: start, closure: false, settings: false }];
  for (let next = open.pop(); next; next = open.pop()) {
    const { at } = next;
    if (next.settings && FUNCTION_EXPRESSIONS.has(at.type)) continue;
    // A closure's own parameter or local (`lazy(() => load().then((t) => t.view))`) is no name of the module.
    if ((at.type === "identifier" || at.type === "shorthand_property_identifier") && !into.has(at.text)
      && !(next.closure && bindingScopeAt(at, at.text, start) === "inner")) into.add(at.text);
    const closure = next.closure || FUNCTION_EXPRESSIONS.has(at.type);
    const run = closure ? null : at.childForFieldName(at.type === "new_expression" ? "constructor" : "function");
    for (const child of at.namedChildren) {
      const ran = child!.id === run?.id;
      if (!(ran && run?.type === "identifier")) open.push({ at: child!, closure, settings: next.settings || (ran && run?.type === "call_expression") });
    }
  }
  return into;
}

/** Whether the module's constant `name` is made from its own `from`, also through other constants (`const Seen = memo(Club), Wired = connect(map)(Seen)`). */
function madeFrom(root: Node, name: string, from: string): boolean {
  const { handed } = initializers(root);
  const seen = new Set([name]);
  for (const at of seen) {
    let names = handed.get(at);
    if (!names) {
      const value = constantInitializer(root, at);
      handed.set(at, (names = value ? handedNames(value) : new Set()));
    }
    if (names.has(from)) return true;
    if (seen.size < 8) for (const n of names) seen.add(n);
  }
  return false;
}

/** A local name's default-export spelling: the component a wrapper it holds is handed (`const Wrapped = memo(Club)` → `Club`), else the name itself. */
function wrappedAlias(name: string, aliasOf: (name: string) => Node | null): string {
  const held = aliasOf(name);
  return (held ? wrappedDefaultName(held, aliasOf) : null) ?? name;
}

/**
 * The factory a value is the result of: `ClubApi()` or `createApi(base)` (a bare name called), also handed to a
 * `new Proxy(…, handler)` that wraps it — "ClubApi". Null for anything else.
 *
 * A gateway exported as a factory's result —
 * `const ClubApi = () => ({ closeClub() { return request(…) } }); export default new Proxy(ClubApi(), handler)`,
 * `export default ClubApi()` or `export const gateway = ClubApi()` — states `ExportInfo.factoryOf` = `ClubApi` (a
 * bare name called, possibly handed to `new Proxy`; this function never judges whether it is a factory). The
 * factory's members, every one a function, become functions of their own (`ClubApi.closeClub`, `exportedFactoryNames`
 * widening the generated-client rule of `functionObjectReturned`, one member enough), so each request belongs to its
 * member. The linker's factory-member step (`exportedFactoryOf`, a two-segment call `Gateway.closeClub` through the
 * default import or the named export) lands the call on that member, INFERRED `direct`; a member the literal does not
 * state, a literal that spreads or one the plugin did not split links nothing, so a namesake member of another
 * gateway is never reached.
 */
function factoryResultOf(value: Node | null | undefined): string | null {
  let at = value ?? null;
  while (at && (at.type === "parenthesized_expression" || at.type === "as_expression" || at.type === "satisfies_expression" || at.type === "non_null_expression")) at = at.namedChild(0);
  if (at?.type === "new_expression" && at.childForFieldName("constructor")?.text === "Proxy") {
    at = at.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment") ?? null;
    while (at && (at.type === "parenthesized_expression" || at.type === "as_expression" || at.type === "satisfies_expression" || at.type === "non_null_expression")) at = at.namedChild(0);
  }
  if (at?.type !== "call_expression") return null;
  const callee = at.childForFieldName("function");
  return callee?.type === "identifier" ? callee.text : null;
}

const exportedResults = new WeakMap<object, ReadonlySet<string>>();

/**
 * The factories whose result the file exports (`export default new Proxy(ClubApi(), …)`, `export default gateway` after
 * `const gateway = ClubApi()`, `export const gateway = ClubApi()`): the names `ExportInfo.factoryOf` states, read once per tree.
 */
export function exportedFactoryNames(root: Node): ReadonlySet<string> {
  const known = exportedResults.get(root.tree);
  if (known) return known;
  const out = new Set<string>();
  for (const stmt of root.tree.rootNode.namedChildren) {
    if (stmt?.type !== "export_statement") continue;
    const declaration = stmt.childForFieldName("declaration");
    if (declaration) {
      for (const d of declaration.namedChildren) {
        if (d?.type !== "variable_declarator") continue;
        const f = factoryResultOf(d.childForFieldName("value"));
        if (f) out.add(f);
      }
      continue;
    }
    if (!stmt.children.some((k) => k.type === "default" || k.type === "=")) continue;
    const value = stmt.childForFieldName("value");
    const f = value?.type === "identifier" ? factoryResultOf(topLevelInitializer(root.tree.rootNode, value.text)) : factoryResultOf(value);
    if (f) out.add(f);
  }
  exportedResults.set(root.tree, out);
  return out;
}
