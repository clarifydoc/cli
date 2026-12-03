/*
 * The semantic predicate of grammars-v4's Lua grammar (lua/TypeScript/LuaParserBase.ts, MIT licence — see
 * grammars/antlr/lua/LuaParser.g4), ported from the `antlr4` runtime to antlr4ng.
 */
import { Parser, PredictionMode, type CommonTokenStream, RuleTransition, type ATN, type ATNState, type ParserRuleContext, type TokenStream } from "antlr4ng";
import { LuaLexer } from "./LuaLexer.js";

/** Tokens that open a call's arguments, or a `:method` call, right after a name path. */
const CALL_OPENERS: ReadonlySet<number> = new Set([
  LuaLexer.OP, LuaLexer.COL, LuaLexer.OCU, LuaLexer.NORMALSTRING, LuaLexer.CHARSTRING, LuaLexer.LONGSTRING,
]);

/** The alternative of `decision` whose start reaches `rule` before a token (which alternative a sub-rule is), or 0. */
function altReaching(atn: ATN, decision: number, rule: number): number {
  const state = atn.decisionToState[decision]!;
  for (let i = 0; i < state.transitions.length; i++) {
    const seen = new Set<number>();
    const queue: ATNState[] = [state.transitions[i]!.target];
    while (queue.length > 0) {
      const s = queue.pop()!;
      if (seen.has(s.stateNumber)) continue;
      seen.add(s.stateNumber);
      for (const t of s.transitions) {
        if (t instanceof RuleTransition) {
          if (t.ruleIndex === rule) return i + 1;
        } else if (t.isEpsilon) queue.push(t.target);
      }
    }
  }
  return 0;
}

/** `stat`'s choice between an assignment (`varlist '=' explist`) and a call statement, found once per grammar. */
interface StatementDecision {
  decision: number;
  assignment: number;
  call: number;
}

const STATEMENT_DECISIONS = new WeakMap<ATN, StatementDecision>();

function statementDecision(atn: ATN, ruleNames: readonly string[]): StatementDecision {
  let found = STATEMENT_DECISIONS.get(atn);
  if (found) return found;
  const rule = (name: string) => {
    const index = ruleNames.indexOf(name);
    if (index < 0) throw new Error(`Lua grammar: no rule ${name}`);
    return index;
  };
  const stat = rule("stat");
  const varlist = rule("varlist");
  const call = rule("functioncall");
  for (let d = 0; d < atn.decisionToState.length; d++) {
    if (atn.decisionToState[d]!.ruleIndex !== stat) continue;
    const assignment = altReaching(atn, d, varlist);
    const callAlt = altReaching(atn, d, call);
    if (assignment > 0 && callAlt > 0) {
      found = { decision: d, assignment, call: callAlt };
      break;
    }
  }
  if (!found) throw new Error("Lua grammar: no statement decision");
  STATEMENT_DECISIONS.set(atn, found);
  return found;
}

export abstract class LuaParserBase extends Parser {
  constructor(input: TokenStream) {
    super(input);
  }

  /**
   * True when the name path starting here (`a.b[c].d`) is NOT called — despite the name, the guard of the
   * plain-variable alternative. Upstream looked only at the token after the first name, so
   * `gio.File.open(p):read()` read as the variable `gio.File.open` followed by a new statement `(p):read()`.
   */
  protected IsFunctionCall(): boolean {
    const stream = this.inputStream;
    if (stream.LA(1) !== LuaLexer.NAME) return false;
    let k = 2;
    for (;;) {
      const t = stream.LA(k);
      if (t === LuaLexer.DOT && stream.LA(k + 1) === LuaLexer.NAME) k += 2;
      else if (t === LuaLexer.OB) {
        // Skip a balanced `[ … ]`.
        let depth = 0;
        do {
          const u = stream.LA(k++);
          if (u === LuaLexer.OB) depth++;
          else if (u === LuaLexer.CB) depth--;
          else if (u === -1) return true;
        } while (depth > 0);
      } else return !CALL_OPENERS.has(t);
    }
  }

  /**
   * Settles `stat`'s choice between an assignment and a call statement from tokens in an SLL pass. Both start with
   * the same prefix expression (`a.b[c](x).d`), so prediction read all of it, every argument list and table
   * constructor in it, to find the `=` or the end of the statement: most of the grammar's prediction time. The scan
   * skips the first name or parenthesized expression, then each `.name`, `[…]`, `:name` call, argument list, table
   * or string suffix; a chain ending in a call that is followed by anything but `=` or `,` is a call statement, one
   * ending in a name or an index that is followed by `=` or `,` an assignment, and what else follows is left to
   * prediction (an invalid statement, which the full-context pass then reports), as is every full-context pass.
   * Call once after the parser's construction: the simulator exists only then.
   */
  settleStatements(): void {
    const simulator = this.interpreter;
    const { decision: settled, assignment, call } = statementDecision(this.atn, this.ruleNames);
    const stream = this.inputStream as CommonTokenStream;
    // `LT(k)` walks k on-channel tokens, so a scan reads the stream's on-channel types once, as a flat array.
    let types: Int32Array | undefined;
    let compact: Int32Array | undefined;
    const predict = simulator.adaptivePredict.bind(simulator);
    simulator.adaptivePredict = (input: TokenStream, decision: number, outer: ParserRuleContext | null): number => {
      if (decision === settled && simulator.predictionMode === PredictionMode.SLL) {
        if (!types || !compact) {
          stream.fill();
          const all = stream.getTokens();
          types = new Int32Array(all.length + 1);
          compact = new Int32Array(all.length + 1);
          let n = 0;
          for (let i = 0; i < all.length; i++) {
            compact[i] = n;
            if (all[i]!.channel === 0) types[n++] = all[i]!.type;
          }
          compact[all.length] = n;
          types[n] = -1;
          types = types.subarray(0, n + 1);
        }
        const form = this.statementForm(types, compact[stream.index]!);
        if (form === 1) return assignment;
        if (form === 2) return call;
      }
      return predict(input, decision, outer);
    };
  }

  /** 1 for an assignment, 2 for a call statement, 0 where prediction must read on. */
  private statementForm(types: Int32Array, from: number): number {
    const at = (i: number): number => types[i < types.length ? i : types.length - 1]!;
    let k = from;
    const first = at(k);
    let calls = false;
    let suffixed = false;
    if (first === LuaLexer.NAME) k++;
    else if (first === LuaLexer.OP) {
      k = this.afterGroup(at, k);
      if (k < 0) return 0;
    } else return 0;
    for (;;) {
      const t = at(k);
      if (t === LuaLexer.DOT) {
        if (at(k + 1) !== LuaLexer.NAME) return 0;
        k += 2;
        calls = false;
        suffixed = true;
      } else if (t === LuaLexer.OB) {
        k = this.afterGroup(at, k);
        if (k < 0) return 0;
        calls = false;
        suffixed = true;
      } else if (t === LuaLexer.COL) {
        if (at(k + 1) !== LuaLexer.NAME) return 0;
        const open = at(k + 2);
        if (open !== LuaLexer.OP && open !== LuaLexer.OCU && open !== LuaLexer.NORMALSTRING && open !== LuaLexer.CHARSTRING && open !== LuaLexer.LONGSTRING) return 0;
        k = open === LuaLexer.OP || open === LuaLexer.OCU ? this.afterGroup(at, k + 2) : k + 3;
        if (k < 0) return 0;
        calls = true;
      } else if (t === LuaLexer.OP || t === LuaLexer.OCU) {
        k = this.afterGroup(at, k);
        if (k < 0) return 0;
        calls = true;
      } else if (t === LuaLexer.NORMALSTRING || t === LuaLexer.CHARSTRING || t === LuaLexer.LONGSTRING) {
        k++;
        calls = true;
      } else {
        const assigns = t === LuaLexer.EQ || t === LuaLexer.COMMA;
        if (calls) return assigns ? 0 : 2;
        return assigns && (first === LuaLexer.NAME || suffixed) ? 1 : 0;
      }
    }
  }

  /** The lookahead position after the bracketed group (`(…)`, `[…]`, `{…}`) opening at `k`, or -1 at the end of the input. */
  private afterGroup(at: (i: number) => number, k: number): number {
    let depth = 0;
    for (;; k++) {
      const t = at(k);
      if (t === LuaLexer.OP || t === LuaLexer.OB || t === LuaLexer.OCU) depth++;
      else if (t === LuaLexer.CP || t === LuaLexer.CB || t === LuaLexer.CCU) {
        if (--depth === 0) return k + 1;
      } else if (t === -1) return -1;
    }
  }
}
