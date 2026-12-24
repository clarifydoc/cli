import { TerminalNode, type ParserRuleContext, type ParseTree } from "antlr4ng";
import type { NearerReceiver } from "../../../types/language-plugin.js";
import {
  ClosureExpressionContext,
  ConditionContext,
  Function_Context,
  IdentifierPatternContext,
  IfExpressionContext,
  IteratorLoopExpressionContext,
  LetStatementContext,
  MatchArmBodyContext,
  MatchArmContext,
  MatchArmsContext,
  MatchExpressionContext,
  PatternContext,
  PatternNoTopAltContext,
  PredicateLoopExpressionContext,
  StatementsContext,
  StructPatternFieldContext,
  type ConditionOperandContext,
  type PatternWithoutRangeContext,
} from "../../../parsers/antlr/rust/RustParser.js";
import { nearerBinder, receiverHead, type BinderRules } from "../../shared/nearer-binder.js";
import type { PatternCallName } from "../shared/antlr-calls.js";
import { blankStringLiterals } from "../shared/regex-base.js";
import { CLOSURE_METHODS, ITERATORS, KEEPING } from "./element-types.js";
import { isExpr, view } from "./expression-view.js";
import { initializerCall, initializerType } from "./locals.js";

/**
 * The binding nearest to a call on a name the function binds more than once: a closure's parameter, a `for` variable, what
 * `if let`, `while let`, `let … else` or a match arm takes out, a `let` of the block. Rust binds a value anew under its own
 * name to use it (`let club = club?;`, `if let Some(club) = club`, `let club = club.clone();`): such a binding is none.
 */

/** Members whose result is the value they are called on, or what it wraps. */
const KEEPS = new Set([
  "clone", "to_owned", "as_ref", "as_mut", "as_deref", "as_deref_mut", "borrow", "borrow_mut", "try_borrow", "try_borrow_mut", "lock", "try_lock", "blocking_lock",
  "read", "try_read", "write", "try_write", "upgrade", "downgrade", "cloned", "copied", "take",
  "unwrap", "expect", "unwrap_or_default", "unwrap_or_else", "unwrap_or", "ok", "ok_or", "ok_or_else", "map_err", "context", "with_context", "into_inner",
]);
/** …of them the ones that take the value out of an `Option` or a `Result`. */
const TAKES_OUT = /^(?:unwrap(?:_\w+)?|expect)$/;
/** Members that hand out what a collection holds under a key, in an `Option`. */
const TAKES_ITEM = new Set(["get", "get_mut", "first", "last", "first_mut", "last_mut", "pop", "pop_front", "pop_back", "front", "back", "front_mut", "back_mut", "remove"]);
/** Paths that hand on the value they are given. */
const WRAPPERS = /^(?:(?:std::)?(?:sync::|rc::|boxed::)?(?:(?:Arc|Rc|Box)::(?:new|clone|downgrade)|Weak::upgrade)|Some|Ok)$/;

/** Iterators over what a map holds, its keys left out. */
const VALUES = /^(?:into_)?values(?:_mut)?$/;

/** What the reader knows of the file: where the arguments of a macro, parsed on their own, were written. */
export interface RustSource {
  hosts: Map<ParserRuleContext, ParserRuleContext>;
  /** The type of the `impl` around a function, what `Self` is there. */
  selfType(fn: ParserRuleContext): string | null;
  /** The call an expression is, as the function's calls name it. */
  nameOf(call: ParserRuleContext): PatternCallName | null;
}

/** The value an expression is once its references, `?`, `.await` and keeping members are off; `out` when one of them took it out of an `Option` or a `Result`. */
function kept(node: ParseTree): { value: ParseTree; out: boolean } {
  let out = false;
  for (let value = node; ; ) {
    const v = view(value);
    if (v.k === "through") {
      out ||= (value as ParserRuleContext).children?.at(-1)?.getText() === "?";
      value = v.inner;
    } else if (v.k === "method" && KEEPS.has(v.name)) {
      out ||= TAKES_OUT.test(v.name);
      value = v.recv;
    } else if (v.k === "call" && v.args.length === 1 && WRAPPERS.test(v.callee.getText())) value = v.args[0]!;
    else return { value, out };
  }
}

/** The one name a plain path is (`club`); null for a longer path or another expression. */
function plainName(node: ParseTree): string | null {
  const v = view(node);
  const text = v.k === "path" ? node.getText() : "";
  return /^[a-z_]\w*$/.test(text) && text !== "self" ? text : null;
}

/** The names a pattern binds, a field's shorthand (`Club { coach }`) too. */
function patternNames(pattern: ParseTree): string[] {
  const names: string[] = [];
  const stack: ParseTree[] = [pattern];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (node instanceof TerminalNode) continue;
    const name = node instanceof IdentifierPatternContext ? node.identifier().getText() : node instanceof StructPatternFieldContext && !node.pattern() ? node.identifier()?.getText() : undefined;
    if (name && /^[a-z_]/.test(name)) names.push(name);
    stack.push(...(node as ParserRuleContext).children);
  }
  return names;
}

/** What `pattern` states of `name` matched against a value that is `whole` and, wrapped in `Some` or `Ok`, holds `held`; null where it binds no such name. */
function patternStated(pattern: ParseTree, name: string, whole: () => NearerReceiver, held: () => NearerReceiver): NearerReceiver | null {
  if (!patternNames(pattern).includes(name)) return null;
  let at: ParseTree = pattern;
  let stated = whole;
  for (;;) {
    const inner = plainPattern(at);
    if (!inner) return {};
    if (inner.identifierPattern()) return inner.identifierPattern()!.AT() ? {} : stated();
    const wrapped = inner.tupleStructPattern();
    const items = wrapped?.tupleStructItems()?.pattern() ?? [];
    if (wrapped && items.length === 1 && /(?:^|::)(?:Some|Ok)$/.test(wrapped.pathInExpression().getText())) {
      at = items[0]!;
      stated = stated === whole ? held : () => ({});
      continue;
    }
    const referred = inner.referencePattern()?.patternWithoutRange();
    if (!referred) return {};
    at = referred;
  }
}

/** The pattern without the wrappers of the grammar: one alternative, no parentheses; null for alternatives or a range. */
function plainPattern(pattern: ParseTree): PatternWithoutRangeContext | null {
  for (let at: ParseTree | undefined = pattern; at; ) {
    if (at instanceof PatternContext) at = at.patternNoTopAlt().length === 1 ? at.patternNoTopAlt(0)! : undefined;
    else if (at instanceof PatternNoTopAltContext) at = at.patternWithoutRange() ?? undefined;
    else {
      const inner: ParseTree | undefined = (at as PatternWithoutRangeContext).groupedPattern()?.pattern();
      if (!inner) return at as PatternWithoutRangeContext;
      at = inner;
    }
  }
  return null;
}

const blocks = new WeakMap<StatementsContext, Map<string, LetStatementContext[]>>();
/** The `let` statements of a block by the names they bind, in source order; read once per block, which may be long. */
function letsOf(block: StatementsContext): ReadonlyMap<string, LetStatementContext[]> {
  let lets = blocks.get(block);
  if (!lets) {
    blocks.set(block, (lets = new Map()));
    for (const statement of block.statement()) {
      const local = statement.letStatement();
      for (const name of local ? new Set(patternNames(local.patternNoTopAlt())) : []) (lets.get(name) ?? lets.set(name, []).get(name)!).push(local!);
    }
  }
  return lets;
}

/** A node as written, spaces and all (`getText` drops them). */
const textOf = (node: ParserRuleContext): string => node.start?.inputStream?.getTextFromRange(node.start.start, node.stop?.stop ?? node.start.stop) ?? "";

/** The members of iterators, options and results that run a closure over the item. */
const RUN_OVER: ReadonlySet<string> = new Set([...CLOSURE_METHODS, "and_then", "is_some_and", "is_none_or", "is_ok_and"]);
/** Members that take a fallback first: their second argument is handed the value. */
const RUN_OVER_SECOND = /^map_or(?:_else)?$/;

/** The call a closure is written as an argument of, through the `Box::new` around it, and which argument it is. */
function handedTo(closure: ClosureExpressionContext): { call: ParserRuleContext | null; arg: number } {
  let given = closure.parent;
  for (let at = given?.parent ?? null; at && !(at instanceof ClosureExpressionContext) && !(at instanceof StatementsContext); at = at.parent) {
    if (!isExpr(at)) continue;
    const v = view(at);
    const arg = v.k === "method" || v.k === "call" ? v.args.findIndex((a) => a === given) : -1;
    if (arg < 0) break;
    if (v.k !== "call" || !WRAPPERS.test(v.callee.getText())) return { call: at, arg };
    given = at;
  }
  return { call: null, arg: -1 };
}

/** The binder rules over one file's trees. */
function rulesFor(source: RustSource): BinderRules<NearerReceiver, ParserRuleContext> {
  const typed = (type: ParserRuleContext): NearerReceiver => {
    const written = textOf(type);
    if (!/\bSelf\b/.test(written)) return { type: written };
    let fn: ParserRuleContext | null = type;
    while (fn && !(fn instanceof Function_Context)) fn = parentOf(fn);
    const self = fn && source.selfType(fn);
    return self ? { type: written.replace(/\bSelf\b/g, self) } : {};
  };
  const parentOf = (node: ParserRuleContext): ParserRuleContext | null => node.parent ?? source.hosts.get(node) ?? null;

  /** `nearerBinder` where a source starts with a name, each answered once: a name bound over itself (`if let Some(x) = x.get(0)`) level after level would double the work with every one. */
  const answered = new Map<ParserRuleContext, Map<string, NearerReceiver | null>>();
  const headBinding = (at: ParserRuleContext, head: string): NearerReceiver | null => {
    let names = answered.get(at);
    if (!names) answered.set(at, (names = new Map()));
    let nearer = names.get(head);
    if (nearer === undefined) names.set(head, (nearer = nearerBinder(at, head, rules)));
    return nearer;
  };

  /** `from` as a source the linker types. Where a nearer binding holds the name it starts with, what that one states, taken on for the name alone. */
  const sourced = (at: ParseTree, from: string, rest: Omit<NearerReceiver, "from">): NearerReceiver => {
    const head = /^\w+/.exec(from)?.[0];
    if (!head) return {};
    const nearer = head === "self" ? null : headBinding(at as ParserRuleContext, head);
    if (!nearer) return { from, ...rest };
    if (from !== head || (!nearer.type && !nearer.from)) return {};
    if (!rest.element && !rest.awaited) return nearer;
    return nearer.element || nearer.awaited || nearer.member ? {} : { ...nearer, ...rest };
  };
  /** A name, a field path or a call as a source; `{}` for any other value. */
  const sourceOf = (value: ParseTree, rest: Omit<NearerReceiver, "from">): NearerReceiver => {
    const name = plainName(value);
    if (name) return sourced(value, name, rest);
    const text = value.getText();
    if (view(value).k === "field" && /^[a-z_]\w*(?:\.[a-z_]\w*)+$/.test(text)) return sourced(value, text, { ...rest, ...(rest.element ? {} : { member: true }) });
    const call = initializerCall(blankStringLiterals(textOf(value as ParserRuleContext)));
    return call ? sourced(value, call.from, rest) : {};
  };
  /** One item of the collection `held` is, or the ordinary result of a method of that name (`name`): a name or a field path only. */
  const itemStated = (held: ParseTree, name: string, awaited: boolean): NearerReceiver => {
    const { value } = kept(held);
    const text = value.getText();
    return /^[a-z_]\w*(?:\.[a-z_]\w*)*$/.test(text) ? sourced(value, `${text}.${name}()`, { element: true, iterator: "dereferenced", ...(awaited ? { awaited: true } : {}) }) : {};
  };
  /** What a value states, or with `out` what the `Option` or `Result` it is holds. */
  const valueStated = (node: ParseTree, out: boolean): NearerReceiver => {
    const { value, out: taken } = kept(node);
    const made = initializerType(blankStringLiterals(textOf(value as ParserRuleContext)));
    if (made) return made === "Self" ? {} : { type: made };
    const v = view(value);
    if (v.k === "index") return itemStated(v.base, "get", false);
    if (v.k === "method" && TAKES_ITEM.has(v.name)) {
      const item = itemStated(v.recv, v.name, out || taken);
      if (item.from) return item;
    }
    return sourceOf(value, out || taken ? { awaited: true } : {});
  };
  /** The element of what an iterator chain runs over; null where nothing in it iterates. */
  const elementStated = (node: ParseTree, looped: boolean): NearerReceiver | null => {
    let at = kept(node).value;
    let iterates = looped;
    let values = false;
    for (let v = view(at); v.k === "method" && (ITERATORS.has(v.name) || KEEPING.has(v.name)); v = view(at)) {
      iterates ||= ITERATORS.has(v.name);
      values ||= VALUES.test(v.name);
      at = kept(v.recv).value;
    }
    return !iterates ? null : values ? itemStated(at, "values", false) : sourceOf(at, { element: true });
  };
  /** What `pair` states of `name` where a loop or a closure takes each item of `node` as one: the numbered element of `enumerate()`, else a map's value. */
  const pairStated = (pair: readonly ParserRuleContext[], node: ParseTree, name: string, looped: boolean): NearerReceiver | null => {
    const over = view(node);
    if (over.k === "method" && over.name === "enumerate") return patternStated(pair[1]!, name, () => elementStated(over.recv, looped) ?? {}, () => ({}));
    let at = kept(node).value;
    for (let v = view(at); v.k === "method" && (v.name === "drain" || KEEPING.has(v.name)); v = view(at)) at = kept(v.recv).value;
    return patternStated(pair[1]!, name, () => itemStated(at, "values", false), () => ({}));
  };
  /** Whether a binding of `name` to `node` keeps the value the name had. */
  const keepsName = (node: ParseTree, name: string): boolean => plainName(kept(node).value) === name;

  const letStated = (statement: LetStatementContext, name: string): NearerReceiver | null => {
    const type = statement.type_();
    const value = statement.expression();
    if (value && !type) return matchStated(statement.patternNoTopAlt(), value, name);
    return patternStated(statement.patternNoTopAlt(), name, () => (type ? typed(type) : {}), () => ({}));
  };
  /** What `pattern` binds `name` to matched against `value`, a tuple's place by place (`match (club, rank) { (club, _) => … }`); null where it keeps the value of the name, or binds no such name. */
  const matchStated = (pattern: ParserRuleContext, value: ParseTree, name: string): NearerReceiver | null => {
    if (keepsName(value, name)) return null;
    const v = view(value);
    const items = v.k === "tuple" ? plainPattern(pattern)?.tuplePattern()?.tuplePatternItems()?.pattern() : undefined;
    if (v.k === "tuple" && items?.length === v.elems.length && !items.some((p) => p.getText() === "..")) {
      const at = items.findIndex((p) => patternNames(p).includes(name));
      return at < 0 ? null : matchStated(items[at]!, v.elems[at]!, name);
    }
    return patternStated(pattern, name, () => valueStated(value, false), () => valueStated(value, true));
  };
  const operandStated = (operand: ConditionOperandContext, name: string): NearerReceiver | null => {
    const pattern = operand.pattern();
    const value = operand.expression();
    return pattern ? matchStated(pattern, value, name) : null;
  };
  const conditionStated = (condition: ConditionContext, from: ParserRuleContext | null, name: string): NearerReceiver | null => {
    let stated: NearerReceiver | null = null;
    for (const operand of condition.conditionOperand()) {
      if (operand === from) break;
      stated = operandStated(operand, name) ?? stated;
    }
    return stated;
  };
  const armStated = (arm: MatchArmContext, name: string): NearerReceiver | null => {
    let match: ParserRuleContext | null = arm.parent;
    while (match && !(match instanceof MatchExpressionContext)) match = match.parent;
    const value = match?.expression();
    return value ? matchStated(arm.pattern(), value, name) : null;
  };
  /** What the parameter `pattern` of `closure` states: its written type, or what the member it is handed to runs it over. */
  const closureStated = (closure: ClosureExpressionContext, name: string): NearerReceiver | null => {
    const parameters = closure.closureParameters()?.closureParam() ?? [];
    const parameter = parameters.find((p) => patternNames(p.patternNoTopAlt()).includes(name));
    if (!parameter) return null;
    const pattern = parameter.patternNoTopAlt();
    const type = parameter.type_();
    if (type) return patternStated(pattern, name, () => typed(type), () => ({}));
    const { call, arg } = handedTo(closure);
    const v = call && view(call);
    if (v?.k !== "method" || parameters.length !== 1 || !(RUN_OVER.has(v.name) || (arg === 1 && RUN_OVER_SECOND.test(v.name)))) {
      const callee = call && source.nameOf(call);
      if (!callee) return {};
      const parameterOf = (out: boolean) => (): NearerReceiver => ({ from: callee.name, handed: { line: callee.line, arg, param: parameters.indexOf(parameter) }, ...(out ? { awaited: true } : {}) });
      return patternStated(pattern, name, parameterOf(false), parameterOf(true));
    }
    const pair = pattern.patternWithoutRange()?.tuplePattern()?.tuplePatternItems()?.pattern();
    if (pair) return (pair.length === 2 && CLOSURE_METHODS.has(v.name) && pairStated(pair, v.recv, name, false)) || {};
    // `clubs.iter().map(|club| …)` hands an element, `maybe.map(|club| …)` what the `Option` or `Result` holds.
    if (keepsName(v.recv, name)) return null;
    return patternStated(pattern, name, () => elementStated(v.recv, v.name === "retain") ?? valueStated(v.recv, true), () => ({}));
  };

  const rules: BinderRules<NearerReceiver, ParserRuleContext> = {
    tree: { typeOf: (node) => (node instanceof Function_Context ? "fn" : ""), parentOf: (node) => (node instanceof Function_Context ? null : parentOf(node)) },
    functions: new Set(["fn"]),
    bindingAt(scope, from, name) {
      if (scope instanceof StatementsContext) {
        const lets = letsOf(scope).get(name) ?? [];
        for (let i = lets.length - 1; i >= 0; i--) {
          const stated = lets[i]!.stop!.stop < from.start!.start ? letStated(lets[i]!, name) : null;
          if (stated) return stated;
        }
        return null;
      }
      if (scope instanceof MatchArmBodyContext) return from instanceof MatchArmsContext ? null : armStated((scope.parent as MatchArmsContext).matchArm(), name);
      if (scope instanceof MatchArmContext) return armStated(scope, name);
      if (scope instanceof ConditionContext) return conditionStated(scope, from, name);
      if (scope instanceof IfExpressionContext) return from === scope.blockExpression(0) ? conditionStated(scope.condition(), null, name) : null;
      if (scope instanceof PredicateLoopExpressionContext) return from === scope.blockExpression() ? conditionStated(scope.condition(), null, name) : null;
      if (scope instanceof IteratorLoopExpressionContext) {
        if (from !== scope.blockExpression()) return null;
        const pair = scope.pattern().patternNoTopAlt(0)?.patternWithoutRange()?.tuplePattern()?.tuplePatternItems()?.pattern();
        const stated = pair?.length === 2 ? pairStated(pair, scope.expression(), name, true) : null;
        if (stated) return stated;
        return patternStated(scope.pattern(), name, () => elementStated(scope.expression(), true) ?? {}, () => ({}));
      }
      if (scope instanceof ClosureExpressionContext) return closureStated(scope, name);
      if (scope instanceof Function_Context) {
        for (const parameter of scope.functionParameters()?.functionParam() ?? []) {
          const written = parameter.functionParamPattern();
          const type = written?.type_();
          if (written && patternNames(written.pattern()).includes(name)) return type ? typed(type) : {};
        }
      }
      return null;
    },
  };
  return rules;
}

/** Reads the receivers of one file's calls (`rustNearerReceiver`), counting once per function how often it binds each name: most names are bound once, and no walk is needed for them. */
export function nearerReceivers(source: RustSource): (site: ParserRuleContext, call: PatternCallName, receiver: ParseTree | null) => NearerReceiver | null {
  const rules = rulesFor(source);
  const counted = new Map<ParserRuleContext, Map<string, number>>();
  const countOf = (site: ParserRuleContext, name: string): number => {
    let count = 0;
    for (let node: ParserRuleContext | null = site; node; ) {
      let root: ParserRuleContext = node;
      while (!(root instanceof Function_Context) && root.parent) root = root.parent;
      let names = counted.get(root);
      if (!names) {
        counted.set(root, (names = new Map()));
        for (const n of patternNames(root)) names.set(n, (names.get(n) ?? 0) + 1);
      }
      count += names.get(name) ?? 0;
      node = root instanceof Function_Context ? null : source.hosts.get(root) ?? null;
    }
    return count;
  };
  return (site, call, receiver) => {
    if (call.receiverCut || call.receiverType || !call.name.includes(".")) return null;
    const head = receiverHead(call.name);
    if (!head || !/^[a-z_]/.test(head) || (receiver && headName(receiver) !== head)) return null;
    return countOf(site, head) > 1 ? nearerBinder(site, head, rules) : null;
  };
}

/** The plain name an expression of members and calls starts with (`club` of `club.squad()?.first`); null for `self`, a path or any other head. */
function headName(node: ParseTree): string | null {
  for (let at = node; ; ) {
    const v = view(at);
    if (v.k === "path") return plainName(at);
    if (v.k === "method") at = v.recv;
    else if (v.k === "field" || v.k === "index") at = v.base;
    else if (v.k === "through") at = v.inner;
    else return null;
  }
}
