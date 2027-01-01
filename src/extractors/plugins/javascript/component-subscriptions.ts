import type { Node, Tree } from "web-tree-sitter";
import type { ComponentSubscription } from "../../../types/analysis.js";
import { ownValue } from "../../shared/own-value.js";

/**
 * Outputs of a component the code creates itself and subscribes to — a dialog
 * opened by a modal service: `const modal = this.modalService.open(ConfirmDialogComponent)`
 * … `modal.componentInstance.confirmClicked.pipe(first()).subscribe(() => …)`, or
 * `(ref.componentInstance as ClubEditDialogComponent).saved.subscribe(…)`.
 * The markup's `(confirmClicked)="…"` binding, written in code: the
 * component-emit resolver joins the child's emit to the subscribing function.
 */
export function componentSubscriptions(tree: Tree, sourceText: string): ComponentSubscription[] {
  if (!/componentInstance|\.(?:closed|dismissed|result|afterClosed)\b/.test(sourceText)) return [];
  const out: ComponentSubscription[] = [];
  const visit = (n: Node): void => {
    if (n.type === "call_expression") {
      const found = subscriptionOf(n);
      if (found) out.push(found);
    }
    for (const c of n.namedChildren) if (c) visit(c);
  };
  visit(tree.rootNode);
  return out;
}

export function subscriptionOf(call: Node): ComponentSubscription | null {
  const fn = call.childForFieldName("function");
  if (fn?.type !== "member_expression") return null;
  const method = fn.childForFieldName("property")?.text;
  // `ref.result.then(…)`: the promise a dialog's close() resolves.
  if (method === "then") return outcomeOf(fn.childForFieldName("object"), call);
  if (method !== "subscribe") return null;
  // `x.pipe(first()).pipe(…)` before the subscribe: the observable is `x`.
  let source = fn.childForFieldName("object");
  while (source?.type === "call_expression") {
    const inner = source.childForFieldName("function");
    if (inner?.type !== "member_expression") return null;
    // Material's `dialogRef.afterClosed()`.
    if (inner.childForFieldName("property")?.text === "afterClosed") return outcomeOf(source, call);
    if (inner.childForFieldName("property")?.text !== "pipe") return null;
    source = inner.childForFieldName("object");
  }
  if (source?.type !== "member_expression") return null;
  if (ownValue(OUTCOMES, source.childForFieldName("property")?.text ?? "")) return outcomeOf(source, call);
  const event = source.childForFieldName("property")?.text;
  let instance = source.childForFieldName("object");
  let component: string | null = null;
  if (instance?.type === "parenthesized_expression") {
    // `(ref.componentInstance as ClubEditDialogComponent)`
    const cast = instance.namedChild(0);
    if (cast?.type === "as_expression") {
      component = /^[A-Z][\w$]*$/.exec(cast.namedChild(1)?.text ?? "")?.[0] ?? null;
      instance = cast.namedChild(0);
    }
  }
  if (!event || instance?.type !== "member_expression" || instance.childForFieldName("property")?.text !== "componentInstance") return null;
  component ??= openedComponent(instance.childForFieldName("object"), call);
  return component ? { component, event, line: call.startPosition.row + 1 } : null;
}

/** A dialog reference's own outcome → whether the dialog closing or being dismissed fires it. */
const OUTCOMES: Record<string, "close" | "dismiss"> = { closed: "close", result: "close", afterClosed: "close", dismissed: "dismiss" };

/**
 * `ref.closed`, `ref.dismissed`, `ref.result`, `ref.afterClosed()` on the reference a dialog
 * was opened with: what the dialog's own `close(x)` / `dismiss()` runs.
 */
function outcomeOf(source: Node | null, call: Node): ComponentSubscription | null {
  const member = source?.type === "call_expression" ? source.childForFieldName("function") : source;
  if (member?.type !== "member_expression") return null;
  const event = member.childForFieldName("property")?.text ?? "";
  const result = ownValue(OUTCOMES, event);
  const component = result ? openedComponent(member.childForFieldName("object"), call) : null;
  if (!result || !component) return null;
  // A callback that declares a parameter reads what `close(x)` handed over.
  const callback = call.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment");
  const params = callback && /^(?:arrow_function|function_expression|function)$/.test(callback.type) ? callback.childForFieldName("parameters") ?? callback.childForFieldName("parameter") : null;
  const takesResult = !!params && (params.type === "identifier" || params.namedChildren.length > 0);
  return { component, event, line: call.startPosition.row + 1, result, ...(takesResult ? { takesResult } : {}) };
}

/**
 * The component class the reference holding the dialog was opened with: `modal = this.modalService.open(ConfirmDialogComponent, …)`, in the enclosing function —
 * or the field holding it, as written (`this.editClubDialog`).
 */
function openedComponent(ref: Node | null, at: Node): string | null {
  if (!ref || (ref.type !== "identifier" && ref.type !== "member_expression")) return null;
  let scope: Node | null = at.parent;
  while (scope && !/^(?:function_declaration|function_expression|arrow_function|method_definition)$/.test(scope.type)) scope = scope.parent;
  if (!scope) return null;
  const opened = new Set<string>();
  for (const { given, value } of valuesByName(at).get(ref.text) ?? []) {
    if (given.startIndex >= scope.startIndex && given.endIndex <= scope.endIndex) opened.add(openedBy(value));
  }
  return opened.size === 1 && !opened.has("") ? [...opened][0]! : null;
}

/** The component class a call opens, `""` for any other value. */
function openedBy(value: Node): string {
  const open = value.type === "call_expression" ? value.childForFieldName("function") : null;
  if (open?.type !== "member_expression" || open.childForFieldName("property")?.text !== "open") return "";
  const first = value.childForFieldName("arguments")?.namedChildren.find((a) => a?.type !== "comment");
  // `open(this.editClubDialog)`: the class a field holds, which the class or a subclass assigns it.
  const named = first?.type === "identifier" ? /^[A-Z]/ : first?.type === "member_expression" ? /^this\.[A-Za-z_$][\w$]*$/ : null;
  return first && named?.test(first.text) ? first.text : "";
}

/** A declaration or an assignment with the value in it. */
type Given = { given: Node; value: Node };

const valuesOf = new WeakMap<object, ReadonlyMap<string, Given[]>>();

/** What each name or member chain of a file is declared with or given, by its text. */
function valuesByName(at: Node): ReadonlyMap<string, Given[]> {
  const known = valuesOf.get(at.tree);
  if (known) return known;
  const values = new Map<string, Given[]>();
  for (const n of at.tree.rootNode.descendantsOfType(["variable_declarator", "assignment_expression"])) {
    const name = n?.childForFieldName(n.type === "variable_declarator" ? "name" : "left")?.text;
    const value = n?.childForFieldName(n.type === "variable_declarator" ? "value" : "right");
    if (name !== undefined && value) (values.get(name) ?? values.set(name, []).get(name)!).push({ given: n, value });
  }
  valuesOf.set(at.tree, values);
  return values;
}
