import type { Node } from "web-tree-sitter";
import type { ImportInfo } from "../../../types/analysis.js";
import type { VariableAliasBinding } from "../../../types/language-plugin.js";
import { buildImportMaps } from "../../shared/call-graph.js";
import { containerLookup } from "./di.js";
import { localRequireBinding, requiredSource } from "./imports-exports.js";

/**
 * Extract variable-to-call assignments, in any scope.
 * Returns a map: variable name → import source (resolved through imports).
 *
 * Two binding shapes, both ubiquitous in composable/hook code:
 *   - constructed:   `const prisma = new PrismaClient()` → prisma → "@prisma/client"
 *   - whole object:  `const userStore = useUserStore()` → userStore → "../stores/users"
 *     (lets `userStore.save()` classify as a cross-file call into that module)
 *   - typed member:  `actions: ReturnType<typeof useShopCart>["actions"]` (a prop)
 *     → "actions" → the factory's module, as if destructured from its call
 *   - destructured:  `const { refreshCart, updateCartItemQuantity } = useShopCart()`
 *     → each member name → "../composables/useShopCart"
 *     (the calls are BARE names afterwards — without this they read as
 *     unresolvable `internal` calls and every Vue/React click-handler trace
 *     dead-ends one hop from the screen)
 *
 * Bindings are collected from ALL scopes — module level for Vue `<script
 * setup>`, function bodies for React components/hooks. The map is file-global
 * and name-keyed, so a name bound to DIFFERENT sources in different scopes is
 * ambiguous: it is dropped rather than guessed (unique-or-nothing, the same
 * rule the symbol linker follows).
 *
 * Alias flow (`const s = useStore()` then `s.x.y`, cross-file): the scan keeps a timeline of each name's declarations
 * and `=` assignments. An alias of a head bound or assigned more than once is typed by the nearest binding before the
 * alias (a concrete `localTypes` entry, only when that binding states a type); a binding in a nested block before it,
 * an untyped one, a loop around the alias or a head bound by something the timeline does not see leaves it untyped.
 * `LocalType.aliasOf` marks a name assigned from another plain name (`const q = p`).
 */
export function extractJsVariableAliases(
  tree: { rootNode: Node },
  allImports: ImportInfo[],
): Map<string, VariableAliasBinding> {
  // An alias holds file-wide, so a name a function imports for itself (`ImportInfo.scope`) makes none: `const c = new Club()`
  // in a function that binds no `Club` is not of the module another one requires.
  const imports = allImports.filter((i) => !i.scope);
  const aliases = new Map<string, VariableAliasBinding>();
  const conflicted = new Set<string>();
  const { importMap } = buildImportMaps(imports);

  // `const [rows, refresh] = useMatches()`: an element is named by its position (`[1]`), which no
  // function of the factory's module bears, so a call or handler resolves to the factory itself.
  function bindPositions(pattern: Node, source: string, factory: string) {
    pattern.namedChildren.forEach((el, i) => {
      if (el.type === "identifier") bind(el.text, source, factory, `[${i}]`);
    });
  }

  function bind(name: string, source: string, factory: string | undefined, member?: string) {
    if (conflicted.has(name)) return;
    const prev = aliases.get(name);
    // A binding from an unimported factory (no source) is the weakest fact: it never
    // displaces or conflicts with one from an imported factory, which replaces it.
    if (prev !== undefined && (prev.source === "") !== (source === "")) {
      if (prev.source === "") aliases.set(name, { source, factory, ...(member ? { member } : {}) });
      return;
    }
    if (prev !== undefined) {
      if (prev.source !== source) {
        aliases.delete(name);
        conflicted.add(name);
      } else if (prev.factory !== factory) {
        // Same module, different factories — the module is still a safe
        // classification target, but the factory is ambiguous.
        prev.factory = undefined;
      }
      // Two bindings of the name to different members: neither is the one called.
      if (prev.member !== member) delete prev.member;
      return;
    }
    aliases.set(name, { source, factory, ...(member ? { member } : {}) });
  }

  // The locals holding a Vue component's props (`const props = defineProps<{ … }>()`, also through
  // `withDefaults(…)`): a typed prop read through them (`props.actions.updateOne()`) is that prop.
  const propsLocals = new Set<string>();
  const findProps = (node: Node): void => {
    if (node.type === "variable_declarator") {
      const value = node.childForFieldName("value");
      const name = node.childForFieldName("name");
      if (name?.type === "identifier" && value && /^(?:withDefaults\s*\(\s*)?defineProps\s*[<(]/.test(value.text)) propsLocals.add(name.text);
    }
    for (const child of node.namedChildren) if (child) findProps(child);
  };
  if (/\bdefineProps\b/.test(tree.rootNode.text)) findProps(tree.rootNode);

  function walk(node: Node) {
    // A member typed as what a factory returns — a component prop
    // `actions: ReturnType<typeof useMatches>["actions"]` — is that factory's
    // object as much as `const { actions } = useMatches()` would be: a template's
    // `actions.createOne($event)` is a call into the factory's module.
    if (node.type === "property_signature") {
      const name = node.childForFieldName("name");
      const type = node.childForFieldName("type")?.text.replace(/^:\s*/, "");
      const m = type?.match(/^ReturnType<\s*typeof\s+([A-Za-z_$][\w$]*)\s*>(?:\s*\[\s*["'][\w$]+["']\s*\])?$/);
      // `typeof useMatches` may name a type-only import of the factory: it still names its module.
      if (name?.type === "property_identifier" && m) {
        const source = importMap.get(m[1]!) ?? imports.find((i) => i.specifiers.includes(m[1]!))?.source ?? "";
        bind(name.text, source, m[1]!);
        for (const local of propsLocals) bind(`${local}.${name.text}`, source, m[1]!);
      }
    }
    // Match: const/let/var <pattern> = importedFn()
    if (node.type === "lexical_declaration" || node.type === "variable_declaration") {
      for (const decl of node.children) {
        if (decl.type !== "variable_declarator") continue;
        const nameNode = decl.childForFieldName("name");
        let valueNode = decl.childForFieldName("value");
        if (valueNode?.type === "await_expression") {
          valueNode = valueNode.namedChild(valueNode.namedChildCount - 1) ?? valueNode;
        }
        // `const store = isOwn ? useClubStore() : null`: the one factory a branch calls, the other none.
        if (valueNode?.type === "ternary_expression") {
          const arms = [valueNode.childForFieldName("consequence"), valueNode.childForFieldName("alternative")];
          const empty = (n: Node | null) => !!n && (n.type === "null" || n.type === "undefined" || (n.type === "identifier" && n.text === "undefined"));
          const call = arms.find((n) => n && !empty(n));
          if (call && arms.some(empty) && (call.type === "call_expression" || call.type === "new_expression")) valueNode = call;
        }
        if (!nameNode || !valueNode) continue;
        // `const { uncheckAll } = squadPage`, `} = props.dialogState`: members of a local or a prop
        // holding a factory's result, bound once every binding of the file is known.
        if (nameNode.type === "object_pattern" && (valueNode.type === "identifier" || valueNode.type === "member_expression")) {
          fromHolders.push({ pattern: nameNode, holder: valueNode.text });
          continue;
        }
        // A function's own `require` is an import of that function (`ImportInfo.scope`), no file-wide alias.
        if (localRequireBinding(decl)) continue;
        // One in a block of the module's own level (`if (x) { const { promoteClub: promote } = require("./clubs") }`,
        // `const relegate = require("./clubs").relegateClub`) binds the module's members by name, as the same lines at
        // the top of the module do.
        const required = requiredMember(nameNode, valueNode);
        if (required) {
          for (const [local, member] of required.bound) bind(local, required.source, undefined, member);
          continue;
        }
        // `const prisma = new PrismaClient()` binds the receiver just as
        // `const db = drizzle(...)` does — the constructor identifier is the
        // imported name. Without this the single most common ORM idiom left
        // every call on that receiver with an unresolved datastore.
        const isCtor = valueNode.type === "new_expression";
        if (!isCtor && valueNode.type !== "call_expression") continue;
        const fnNode = valueNode.childForFieldName(isCtor ? "constructor" : "function");
        const fnName = fnNode?.text;
        if (!fnName) continue;
        // A factory the file calls by a bare name it does not import (`useGarage()` in a Nuxt page,
        // whose framework imports it): the binding keeps the factory with no source, so a member
        // call remembers it (`CallInfo.via`) for the project pass that knows the module.
        if (!importMap.has(fnName)) {
          if (!isCtor && /^[A-Za-z_$][\w$]*$/.test(fnName)) {
            if (nameNode.type === "identifier") bind(nameNode.text, "", fnName);
            else if (nameNode.type === "object_pattern") {
              for (const prop of nameNode.namedChildren) {
                if (prop.type === "shorthand_property_identifier_pattern") bind(prop.text, "", fnName, prop.text);
                else if (prop.type === "pair_pattern") {
                  const local = prop.childForFieldName("value");
                  if (local?.type === "identifier") bind(local.text, "", fnName, memberKey(prop, local.text));
                }
              }
            }
          }
          continue;
        }
        // `const svc = inject(UserService)` is an instance of UserService, not
        // something `@angular/core` exports: binding it to the injector's
        // module made `svc.countUsers()` a call into an external package. The
        // local's type (FunctionInfo.localTypes) is what resolves it.
        if (!isCtor && containerLookup(valueNode)) continue;
        const source = importMap.get(fnName)!;

        // `const inbox = useInfiniteQuery(computed(() => inboxQuery(page.value)))`: a library query hook's
        // result is its request's own object — `inbox.fetchNextPage()` re-runs the project's query factory
        // the hook was given, so the receiver is bound to that factory (the library's module has no member to name).
        const queried = !isCtor && QUERY_HOOKS.has(fnName) && !isProjectSource(source) ? queryFactoryOf(valueNode, importMap) : undefined;
        if (queried) {
          if (nameNode.type === "identifier") bind(nameNode.text, queried.source, queried.name);
          else if (nameNode.type === "object_pattern") {
            for (const prop of nameNode.namedChildren) if (prop.type === "shorthand_property_identifier_pattern" && QUERY_RESULT_METHODS.has(prop.text)) bind(prop.text, queried.source, queried.name, prop.text);
          }
          continue;
        }

        if (nameNode.type === "identifier") {
          bind(nameNode.text, source, fnName);
        } else if (nameNode.type === "object_pattern") {
          for (const prop of nameNode.namedChildren) {
            // `{ a }` → shorthand_property_identifier_pattern "a";
            // `{ a: b }` → pair_pattern whose value is the local name.
            if (prop.type === "shorthand_property_identifier_pattern") {
              // The key is recorded even unrenamed: a destructured member, not the factory's whole result.
              bind(prop.text, source, fnName, prop.text);
            } else if (prop.type === "pair_pattern") {
              const local = prop.childForFieldName("value");
              if (local?.type === "identifier") bind(local.text, source, fnName, memberKey(prop, local.text));
            }
          }
        } else if (nameNode.type === "array_pattern" && PROJECT_SPECIFIER.test(source)) {
          // Only a project factory: `useState()`'s setter is the library's, and stays as it was.
          bindPositions(nameNode, source, fnName);
        }
      }
    }

    for (const child of node.children) {
      walk(child);
    }
  }

  const fromHolders: Array<{ pattern: Node; holder: string }> = [];
  walk(tree.rootNode);
  // Each member destructured from a holder of a factory's whole result is that factory's member, as
  // if destructured from its call; a holder that is itself one member of a result is left alone.
  for (const { pattern, holder } of fromHolders) {
    const held = conflicted.has(holder) ? undefined : aliases.get(holder);
    if (!held || held.member !== undefined) continue;
    for (const prop of pattern.namedChildren) {
      if (prop.type === "shorthand_property_identifier_pattern") bind(prop.text, held.source, held.factory, prop.text);
      else if (prop.type === "pair_pattern") {
        const local = prop.childForFieldName("value");
        if (local?.type === "identifier") bind(local.text, held.source, held.factory, memberKey(prop, local.text));
      }
    }
  }
  bindSetupReturns(tree.rootNode, aliases, conflicted, bind);
  return aliases;
}

/**
 * A Vue Options-API `setup()` hands what it returns to the component: `return { session, save }` makes
 * `this.session.save()` in `methods` and `session.save()` / `save` in the template the composable's.
 * A returned name that holds a factory's result (or a member of one) is bound as `this.<name>` too — the
 * key a call on `this.session.x` is looked up by; a returned pair `{ doReset: session.reset }` is the
 * bare name `doReset` bound to that member. Only what the file's own bindings already say; nothing guessed.
 */
function bindSetupReturns(
  root: Node,
  aliases: Map<string, VariableAliasBinding>,
  conflicted: ReadonlySet<string>,
  bind: (name: string, source: string, factory: string | undefined, member?: string) => void,
): void {
  if (!/\bsetup\b/.test(root.text)) return;
  const held = (name: string): VariableAliasBinding | undefined => (conflicted.has(name) ? undefined : aliases.get(name));
  const returned = (body: Node): Node | null => {
    let found: Node | null = null;
    for (const stmt of body.namedChildren) if (stmt.type === "return_statement") found = stmt.namedChild(0);
    return found?.type === "parenthesized_expression" ? found.namedChild(0) : found;
  };
  const visit = (node: Node): void => {
    let fn: Node | null = null;
    if (node.type === "method_definition" && node.childForFieldName("name")?.text === "setup") fn = node;
    else if (node.type === "pair" && node.childForFieldName("key")?.text === "setup") {
      const v = node.childForFieldName("value");
      if (v && (v.type === "function_expression" || v.type === "arrow_function")) fn = v;
    }
    const body = fn?.childForFieldName("body");
    const obj = body?.type === "statement_block" ? returned(body) : null;
    if (obj?.type === "object") {
      for (const prop of obj.namedChildren) {
        if (prop.type === "shorthand_property_identifier") {
          const a = held(prop.text);
          if (a && (a.member === undefined || a.member === prop.text)) bind(`this.${prop.text}`, a.source, a.factory, a.member);
        } else if (prop.type === "pair") {
          const key = prop.childForFieldName("key");
          const value = prop.childForFieldName("value");
          if (key?.type !== "property_identifier" || !value) continue;
          if (value.type === "identifier") {
            const a = held(value.text);
            if (a && (a.member === undefined || a.member === key.text)) bind(`this.${key.text}`, a.source, a.factory, a.member);
            if (a && a.member !== undefined) bind(key.text, a.source, a.factory, a.member);
          } else if (value.type === "member_expression") {
            const object = value.childForFieldName("object");
            const member = value.childForFieldName("property")?.text;
            const a = object?.type === "identifier" ? held(object.text) : undefined;
            if (a && a.member === undefined && member) bind(key.text, a.source, a.factory, member);
          }
        }
      }
    }
    for (const child of node.namedChildren) visit(child);
  };
  visit(root);
}

/** A module specifier naming project code: relative, or a conventional source alias (`@/`, `~/`, `#/`). */
const PROJECT_SPECIFIER = /^(?:\.|[@~#]\/)/;

/**
 * Whether an import's source is a file of the project: written relative or by an alias, or already resolved to the
 * project's own path (`app/client/queries/clubs` — three segments or more, never a package's `lodash/fp`).
 */
function isProjectSource(source: string): boolean {
  if (PROJECT_SPECIFIER.test(source) || source.startsWith("src/")) return true;
  return source.split("/").length >= (source.startsWith("@") ? 4 : 3);
}

/** Library hooks that run a request described by a project's query factory. */
const QUERY_HOOKS: ReadonlySet<string> = new Set(["useQuery", "useInfiniteQuery", "useSuspenseQuery", "useSuspenseInfiniteQuery"]);
/** What a query result offers to run its request again. */
const QUERY_RESULT_METHODS: ReadonlySet<string> = new Set(["refetch", "fetchNextPage", "fetchPreviousPage"]);

/**
 * The ONE project function a query hook's arguments call (`useQuery(computed(() => inboxQuery(page.value)))`,
 * `useQuery({ ...inboxQuery(), enabled })`, `useQuery(inboxQuery())`): its name and module. None when the
 * arguments call none, or two different ones.
 */
function queryFactoryOf(call: Node, importMap: ReadonlyMap<string, string>): { name: string; source: string } | undefined {
  const found = new Map<string, string>();
  const visit = (n: Node, top: boolean): void => {
    if (n.type === "call_expression" && !top) {
      const callee = n.childForFieldName("function");
      const source = callee?.type === "identifier" ? importMap.get(callee.text) : undefined;
      if (callee && source && isProjectSource(source)) found.set(callee.text, source);
    }
    for (const c of n.namedChildren) if (c) visit(c, false);
  };
  visit(call, true);
  if (found.size !== 1) return undefined;
  const [name, source] = [...found][0]!;
  return { name, source };
}

/** The key a `{ key: local }` pattern destructures. */
function memberKey(pair: Node, local: string): string | undefined {
  const key = pair.childForFieldName("key");
  return key?.type === "property_identifier" ? key.text : local;
}

/**
 * The module members a declarator binds out of a `require`: a destructured require
 * (`{ saveClub, promoteClub: promote }` → saveClub/saveClub, promote/promoteClub) or a member read
 * off one (`relegate = require("./clubs").relegateClub` → relegate/relegateClub). Null otherwise.
 */
function requiredMember(name: Node, value: Node): { source: string; bound: Array<[string, string]> } | null {
  if (name.type === "identifier" && value.type === "member_expression") {
    const object = value.childForFieldName("object");
    const member = value.childForFieldName("property")?.text;
    const source = object ? requiredSource(object) : null;
    return source !== null && member && member !== "default" ? { source, bound: [[name.text, member]] } : null;
  }
  if (name.type !== "object_pattern") return null;
  const source = requiredSource(value);
  if (source === null) return null;
  const bound: Array<[string, string]> = [];
  for (const prop of name.namedChildren) {
    if (prop.type === "shorthand_property_identifier_pattern") bound.push([prop.text, prop.text]);
    else if (prop.type === "pair_pattern") {
      const local = prop.childForFieldName("value");
      const key = prop.childForFieldName("key");
      if (local?.type === "identifier" && key?.type === "property_identifier") bound.push([local.text, key.text]);
    }
  }
  return { source, bound };
}
