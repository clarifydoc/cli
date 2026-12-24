import { TerminalNode, type ParserRuleContext, type ParseTree } from "antlr4ng";
import { RustLexer } from "../../../parsers/antlr/rust/RustLexer.js";
import {
  RustParser,
  CallParamsContext,
  ClosureExpressionContext,
  ExpressionContext,
  MacroInvocationContext,
  OuterAttributeContext,
  PathExprSegmentContext,
  PathExpressionContext,
  StatementExpressionContext,
  StructExpressionContext,
  type StructExprStructContext,
} from "../../../parsers/antlr/rust/RustParser.js";

/** What a Rust expression of the ANTLR tree is: one reading of the grammar's call, member and wrapper shapes for the readers of a body. */

export const isTerminal = (n: ParseTree | undefined, type: number): boolean => n instanceof TerminalNode && n.symbol.type === type;
export const isExpr = (n: ParseTree | undefined): n is ParserRuleContext => n instanceof ExpressionContext || n instanceof StatementExpressionContext;
/** The expression an attribute stands on (`#[allow(deprecated)] self.load()`): attributes name nothing. */
export const stripAttributes = (n: ParseTree): ParseTree => {
  let cur = n;
  while (isExpr(cur) && cur.children[0] instanceof OuterAttributeContext && isExpr(cur.children.at(-1))) cur = cur.children.at(-1)!;
  return cur;
};
const isIdentifier = (n: ParseTree | undefined): n is ParserRuleContext => !!n && !(n instanceof TerminalNode) && (n as ParserRuleContext).ruleIndex === RustParser.RULE_identifier;

/** An expression by its shape. */
export type View =
  | { k: "path"; node: ParseTree }
  | { k: "closure" }
  | { k: "struct"; ctx: StructExprStructContext }
  | { k: "macro"; ctx: MacroInvocationContext }
  | { k: "method"; node: ParserRuleContext; recv: ParseTree; name: string; args: ParserRuleContext[] }
  | { k: "field"; base: ParseTree; name: string }
  | { k: "call"; node: ParserRuleContext; callee: ParseTree; args: ParserRuleContext[] }
  | { k: "index"; base: ParseTree; index: ParseTree }
  | { k: "through"; inner: ParseTree }
  | { k: "assign"; lhs: ParseTree; rhs: ParseTree }
  | { k: "return"; value: ParseTree | null }
  | { k: "array"; elems: ParserRuleContext[] }
  | { k: "tuple"; elems: ParserRuleContext[] }
  | { k: "other" };
const argsOf = (c: readonly ParseTree[]): ParserRuleContext[] => {
  const params = c.find((x): x is CallParamsContext => x instanceof CallParamsContext);
  return params ? params.expression() : [];
};
export const view = (n0: ParseTree): View => {
  const n = stripAttributes(n0);
  if (!isExpr(n)) return { k: "other" };
  const c = n.children;
  if (c.length === 1) {
    const x = c[0]!;
    if (x instanceof PathExpressionContext) return { k: "path", node: n };
    if (x instanceof ClosureExpressionContext) return { k: "closure" };
    if (x instanceof StructExpressionContext) return { k: "struct", ctx: x.structExprStruct() };
    if (x instanceof MacroInvocationContext) return { k: "macro", ctx: x };
    return { k: "other" };
  }
  if (isExpr(c[0]) && isTerminal(c[1], RustLexer.DOT) && c[2] instanceof PathExprSegmentContext && isTerminal(c[3], RustLexer.LPAREN)) {
    return { k: "method", node: n, recv: c[0]!, name: c[2].pathIdentSegment().getText(), args: argsOf(c) };
  }
  if (c.length === 3 && isExpr(c[0]) && isTerminal(c[1], RustLexer.DOT) && isIdentifier(c[2])) return { k: "field", base: c[0]!, name: c[2].getText() };
  if (isExpr(c[0]) && isTerminal(c[1], RustLexer.LPAREN)) return { k: "call", node: n, callee: c[0]!, args: argsOf(c) };
  if (c.length === 4 && isExpr(c[0]) && isTerminal(c[1], RustLexer.LSQUAREBRACKET)) return { k: "index", base: c[0]!, index: c[2]! };
  if (c.length === 2 && isExpr(c[0]) && isTerminal(c[1], RustLexer.QUESTION)) return { k: "through", inner: c[0]! };
  if (c.length === 3 && isExpr(c[0]) && (isTerminal(c[1], RustLexer.KW_AS) || (isTerminal(c[1], RustLexer.DOT) && isTerminal(c[2], RustLexer.KW_AWAIT)))) return { k: "through", inner: c[0]! };
  if ((isTerminal(c[0], RustLexer.AND) || isTerminal(c[0], RustLexer.ANDAND) || isTerminal(c[0], RustLexer.STAR)) && isExpr(c.at(-1))) return { k: "through", inner: c.at(-1)! };
  if (c.length === 3 && isExpr(c[0]) && isTerminal(c[1], RustLexer.EQ) && isExpr(c[2])) return { k: "assign", lhs: c[0]!, rhs: c[2]! };
  if (isTerminal(c[0], RustLexer.KW_RETURN)) return { k: "return", value: isExpr(c[1]) ? c[1]! : null };
  if (isTerminal(c[0], RustLexer.LPAREN)) {
    const inner = c.filter(isExpr);
    if (inner.length === 1 && isTerminal(c.at(-1), RustLexer.RPAREN)) return { k: "through", inner: inner[0]! };
    const elements = c.find((x): x is ParserRuleContext => !(x instanceof TerminalNode) && (x as ParserRuleContext).ruleIndex === RustParser.RULE_tupleElements);
    return elements ? { k: "tuple", elems: (elements.children.filter(isExpr) as ParserRuleContext[]) } : { k: "other" };
  }
  if (isTerminal(c[0], RustLexer.LSQUAREBRACKET)) {
    const elements = c.find((x): x is ParserRuleContext => !(x instanceof TerminalNode) && (x as ParserRuleContext).ruleIndex === RustParser.RULE_arrayElements);
    if (!elements || elements.children.some((x) => isTerminal(x, RustLexer.SEMI))) return { k: "other" };
    return { k: "array", elems: elements.children.filter(isExpr) as ParserRuleContext[] };
  }
  return { k: "other" };
};
