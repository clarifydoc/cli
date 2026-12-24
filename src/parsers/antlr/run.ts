import {
  BailErrorStrategy,
  BaseErrorListener,
  CommonTokenStream,
  DefaultErrorStrategy,
  ParseCancellationException,
  PredictionMode,
  type CharStream,
  type Lexer,
  type Parser,
  type ParserRuleContext,
} from "antlr4ng";

import { normalizeSource } from "../normalize-source.js";
import { SourceStream } from "./source-stream.js";

export { normalizeSource };

/**
 * The full-context pass's budget, in tokens of full-context lookahead rather than time, so that a file's reading
 * never depends on how busy the machine is: a base, and a share per character of the source. A step costs about
 * 0.1 ms, so this is the 250 ms + 20 ms per KB it was first measured as.
 */
const LL_STEPS = 2_500;
const LL_CHARS_PER_STEP = 5;

/** Counts the syntax errors a lexer or parser reports, instead of printing them. */
class ErrorCounter extends BaseErrorListener {
  count = 0;
  override syntaxError(): void {
    this.count++;
  }
}

export interface AntlrParse<T extends ParserRuleContext> {
  tree: T;
  /** Lexer and parser errors together: a file with any was not read as the grammar reads it. */
  errors: number;
}

/** A parse that stops at its first error: no tree then, and the errors seen up to it. */
export interface AntlrCheck<T extends ParserRuleContext> {
  tree: T | null;
  errors: number;
}

/**
 * Parses `source` with a generated lexer and parser, starting at `entry`: first with SLL prediction and a
 * parser that gives up at the first error — the fast path, exact whenever it succeeds — and again with full
 * LL only when that fails, which is what reports the errors. With `firstError`, the LL pass gives up at its
 * first error too, for a reader whose file is not read at all once it has one: error recovery is where a
 * full-context parse spends seconds on a file that will not be used — and gives up past a lookahead budget.
 */
export function parseWithAntlr<P extends Parser, T extends ParserRuleContext>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
  entry: (parser: P) => T,
): AntlrParse<T>;
export function parseWithAntlr<P extends Parser, T extends ParserRuleContext>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
  entry: (parser: P) => T,
  options: { firstError: true },
): AntlrCheck<T>;
export function parseWithAntlr<P extends Parser, T extends ParserRuleContext>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
  entry: (parser: P) => T,
  options?: { firstError: true },
): AntlrCheck<T> {
  let made: P | undefined;
  try {
    return parseOnce(source, makeLexer, (tokens) => (made = makeParser(tokens)), entry, options);
  } finally {
    if (made) boundPredictionCache(made);
  }
}

/**
 * Parses `source` once with SLL prediction and a parser that gives up at its first error, for a reader that has a
 * hint-giving lexer the grammar needs no full-context prediction with: null when that fails, and the caller reads
 * again with `parseWithAntlr` and the plain lexer, which is what decides every file the hints did not carry.
 */
export function parseSll<P extends Parser, T extends ParserRuleContext>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
  entry: (parser: P) => T,
): AntlrParse<T> | null {
  const { parser, errors } = sllParser(source, makeLexer, makeParser);
  try {
    const tree = entry(parser);
    return errors.count === 0 ? { tree, errors: 0 } : null;
  } catch {
    return null;
  } finally {
    boundPredictionCache(parser);
  }
}

/** DFA states one grammar's prediction cache may hold before it is emptied (see `boundPredictionCache`). */
const MAX_DFA_STATES = 10_000;

/**
 * Empties a grammar's prediction cache once it holds more than `MAX_DFA_STATES` states. The cache (one DFA per
 * decision, shared by every parse of the grammar in the process) only ever grows: each state keeps the ATN
 * configuration set it was built from, and a worker reading a thousand varied C files held 450 MB of them. A
 * prediction never depends on what the cache holds — a cold parse reads a file as a warm one does — so emptying
 * it between parses costs only the time to rebuild the states the next files need.
 */
export function boundPredictionCache(parser: Parser, maxStates = MAX_DFA_STATES): void {
  let states = 0;
  for (const dfa of parser.interpreter.decisionToDFA) states += dfa.length;
  if (states > maxStates) parser.interpreter.clearDFA();
}

/** A parser over `source` in SLL mode that gives up at its first error, its token stream, and the lexer's error count. */
function sllParser<P extends Parser>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
): { parser: P; tokens: CommonTokenStream; errors: ErrorCounter } {
  const lexer = makeLexer(new SourceStream(normalizeSource(source)));
  const errors = new ErrorCounter();
  lexer.removeErrorListeners();
  lexer.addErrorListener(errors);
  const tokens = new CommonTokenStream(lexer);
  const parser = makeParser(tokens);
  parser.removeErrorListeners();
  parser.interpreter.predictionMode = PredictionMode.SLL;
  parser.errorHandler = new BailErrorStrategy();
  return { parser, tokens, errors };
}

function parseOnce<P extends Parser, T extends ParserRuleContext>(
  source: string,
  makeLexer: (input: CharStream) => Lexer,
  makeParser: (tokens: CommonTokenStream) => P,
  entry: (parser: P) => T,
  options?: { firstError: true },
): AntlrCheck<T> {
  const { parser, tokens, errors } = sllParser(source, makeLexer, makeParser);
  try {
    return { tree: entry(parser), errors: errors.count };
  } catch {
    tokens.seek(0);
    parser.reset();
    parser.interpreter.predictionMode = PredictionMode.LL;
  }
  if (options?.firstError) {
    // Full-context prediction can take seconds where a grammar is ambiguous; a file that needs more than a budget
    // several times a normal parse's is read as having an error.
    // Each full-context reach set is one token of that lookahead.
    const simulator = parser.interpreter as unknown as { computeReachSet: (closure: unknown, t: number, fullCtx: boolean) => unknown };
    const reach = simulator.computeReachSet;
    let steps = LL_STEPS + source.length / LL_CHARS_PER_STEP;
    simulator.computeReachSet = (closure, t, fullCtx) => {
      if (fullCtx && --steps < 0) throw new ParseCancellationException(new Error("full-context prediction over budget"));
      return reach.call(simulator, closure, t, fullCtx);
    };
    try {
      return { tree: entry(parser), errors: errors.count };
    } catch {
      return { tree: null, errors: errors.count + 1 };
    } finally {
      simulator.computeReachSet = reach;
    }
  }
  parser.errorHandler = new DefaultErrorStrategy();
  parser.addErrorListener(errors);
  const tree = entry(parser);
  return { tree, errors: errors.count };
}
