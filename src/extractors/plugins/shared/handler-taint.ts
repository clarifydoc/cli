import type { Node, Tree } from "web-tree-sitter";
import type { SecurityCategory, SecurityIssue, TaintFacts } from "../../../types/analysis.js";
import { cutText } from "../../../core/cut-text.js";
import { SKIP, pushReversed, walkNamedNodes } from "../../shared/tree-walk.js";

/**
 * Request input followed through ONE request handler to a dangerous call —
 * the cheap, deterministic slice of taint analysis that answers "does what
 * the client sends reach this query / command / file path / URL / redirect".
 *
 * Seeds are only request input — the handler's request object read
 * (`request.args`, `req.query`), or a parameter a framework fills from the
 * request — never "every parameter", which buries real findings in noise.
 * Taint follows the handler's assignments in source order; a sanitizer
 * (`int()`, `parseInt`, `shlex.quote`, `secure_filename` …) clears it, and so
 * does reassigning the name from clean data. A sink fires on the argument
 * that carries the danger (a query's TEXT, not its bound parameters), so a
 * parameterized query never reports.
 *
 * Across functions of the same file: input passed to another function the
 * file declares (`build_query(name)`, `self.lookup(id)`) is followed into it
 * with that parameter tainted — its sinks report with the whole path — and a
 * helper that returns a tainted parameter taints its caller's result. Two
 * calls deep at most; for a helper in another file `summarize` states which parameters reach a sink, one on its own
 * line too, and core joins that to the call (`cross-file-taint.ts`).
 *
 * An `open-redirect` or `ssrf` sink is one a fixed host does not reach (`HOST_CATEGORIES`); a value led by something the
 * request does not control (`base + r.URL.Path`, `"#{root}…"`, `leadingOperand`) keeps its host; a condition that
 * checks a request read (`sourceReads`) clears that read for the rest of the handler; a guard (`startsWith`,
 * `safe…(`, `valid…(` on the value in an `if`) counts as a check. Precision first: every finding is an accusation.
 *
 * A language read by ANTLR or regex has no `ast.taint` hook: its meta states `regexTaint` (`{ gate, taint }`) and
 * `file-analyzer.ts` parses a file whose source matches `gate` once more with the one tree-sitter grammar the
 * manifest registers (the `taint` feature switches it off) and runs this same walk — never on a test or generated
 * file or a tree with syntax errors (Go, Ruby, Rust). Optional spec hooks: `binds` (a call that fills a variable
 * from the request without assigning it), `stringReads`, `valueParts` (data read by one rule in the walk: an
 * expression whose value is less than its text — a comparison, an `if`/`match`), `bound` (a tagged SQL template), and `condition(ifNode)`, the one
 * hook for the nodes a guard is looked for in.
 *
 * The plugin supplies the grammar's shapes and the vocabulary (what a handler is, the request-input regex,
 * assignment/call shapes, sanitizers, propagators, sinks with the argument that carries the danger); this module
 * owns the algorithm. In a nested function a name that is its own parameter is not the outer one (`walkInner`).
 */
export interface TaintSpec {
  /** Function node types. */
  functionTypes: ReadonlySet<string>;
  /** Node types of further functions (lambdas, closures): neither a handler nor a helper, but their parameters are their own too. */
  lambdaTypes?: ReadonlySet<string>;
  /**
   * Whether `fn` handles a request, and which of its parameters the
   * framework fills from the request (`null` = not a handler).
   */
  handler(fn: Node): { taintedParams: string[] } | null;
  /** An expression that reads request input (`request.args[…]`, `req.body.x`). */
  source: RegExp;
  /** Assignments in a body: the names bound, the value expression. */
  assignment(node: Node): { names: string[]; value: Node; keep?: boolean } | null;
  /** A call in a body: callee text and its arguments in order. */
  call(node: Node): { callee: string; args: Node[] } | null;
  /** A value wrapped whole in a sanitizer call: clean for every sink. */
  sanitizer: RegExp;
  /**
   * File-name calls (`path.basename`, `os.path.basename`, `FilenameUtils.getName`, `Path.GetFileName`):
   * the value is safe for a path-traversal sink only and stays tainted for the others (a file name
   * is no defence against command or SQL injection); the call carries its argument's taint like a propagator.
   */
  fileNameSanitizers?: ReadonlyArray<{ call: RegExp }>;
  /**
   * Calls whose result carries their arguments' taint — path joins, string
   * formatting, URL joins. Any other function's result is not followed: what
   * `self.service.render(name)` returns is not `name`. A method called ON a
   * tainted value (`name.strip()`) still carries it, through its receiver.
   */
  propagator: RegExp;
  /** Statement types whose condition can check a value (`if`). */
  ifTypes: ReadonlySet<string>;
  sinks: readonly TaintSink[];
  /**
   * The grammar's string literal node types, whose text is data — only their
   * interpolations (`interpolationTypes`) are code. Added to the defaults
   * (`string`, `template_string`, `concatenated_string`).
   */
  stringTypes?: ReadonlySet<string>;
  /** Node types inside a string that are code (`{name}` in C#, `$id` in PHP). */
  interpolationTypes?: ReadonlySet<string>;
  /** A function's name (default: its `name` field). */
  functionName?(fn: Node): string | null;
  /** The functions that are called through what holds them, where their own name does not do. */
  held?: {
    /** What holds a function: a variable (`const wash = (kit) => …`), the property of an object. */
    holder(fn: Node): Node | null;
    /** Whether a call of `callee` in `fn` reaches the function that `holder` holds. No other call does. */
    isCalled(fn: Node, callee: string, holder: Node): boolean;
  };
  /** A function's parameter names in order (default: read off its parameter list). */
  paramNames?(fn: Node): string[];
  /** Return statement types (default: `return_statement`). */
  returnTypes?: ReadonlySet<string>;
  /** The nodes an `if`'s guard is looked for in (default: its `condition` field; Go adds the initializer: `if _, ok := allowed[x]; !ok`). Their text joined by `; ` is what the guard patterns read; the nodes give each guard its polarity. */
  condition?(ifNode: Node): Node[];
  /**
   * The first operand of a concatenation (`dest + r.URL.Path` → `dest`), null for any other expression. A value that
   * starts with something the request does not control (a configured base URL, a literal host) keeps its host: it is
   * no open redirect and no server-side request forgery, whatever follows (`hostFixed`; a bare `"/"` leads nowhere).
   * Where it is the scheme alone (`scheme + "://" + host`), the value behind it is what counts.
   */
  leadingOperand?(value: Node): Node | null;
  /**
   * The whole read of a request value inside a text (`params[:id]`, `c.Query("sort")`), global. A condition that checks
   * such a read (`ALLOWED.include?(params[:sort])`) clears the same read for the rest of the handler, as it clears a
   * checked local; without it only names are cleared, and a handler that checks and re-reads the input stays accused.
   */
  sourceReads?: RegExp;
  /** Further condition shapes that check a value, beside the shared ones (Ruby `start_with?`, Go `strings.HasPrefix`). */
  guard?: RegExp;
  /** Further statements that end a failed check's branch, beside the shared ones (Rails `redirect_to`, `render`, `head` answer the request; a second answer raises). Matched at the statement's start. */
  exit?: RegExp;
  /**
   * The names a statement fills from the request without an assignment: `c.ShouldBindJSON(&req)` binds the body into
   * `req` (a name, or `req.Field` for each field of a struct the file declares that can hold text). Read in source
   * order like an assignment; `fn` is the function being followed.
   */
  binds?(node: Node, fn: Node): string[] | null;
  /**
   * The variables a string literal reads without an interpolation node: Rust's `format!("… {name}")` captures
   * `name` by the braces, so the literal's own text names what it reads. Space-separated names, or null.
   */
  stringReads?(literal: Node): string | null;
  /**
   * Expressions whose VALUE is less than their text (`ValuePart`): an `if` expression's arms (never its condition), a
   * `match`'s arm values (never its scrutinee), a comparison's none (a boolean). Data, read by the one rule.
   */
  valueParts?: readonly ValuePart[];
  /** Whether an expression hands every value in it over apart from its text (a SQL template whose tag binds them): it carries no taint. */
  bound?(node: Node): boolean;
}

/** What an expression of one node type is worth as a value; the first entry of its type whose `operator` fits applies. */
export type ValuePart = { type: string } & (
  /** A boolean (a comparison, `&&`): no payload. `operator` limits it to the operators named. */
  | { none: true; operator?: RegExp }
  /** The nodes of these fields (`if`: `consequence`, `alternative`). */
  | { fields: readonly string[] }
  /** Every named child (an `else` clause). */
  | { children: true }
  /** The `value` of each `arm` below the `in` field (`match`: `body` → `match_arm` → `value`). */
  | { arms: { in: string; arm: string; value: string } }
);

/** The parts a node's value is made of, or null when its whole text is (`TaintSpec.valueParts`). */
function valueOf(node: Node, parts: readonly ValuePart[]): Node[] | null {
  for (const p of parts) {
    if (p.type !== node.type) continue;
    if ("none" in p) {
      if (!p.operator || p.operator.test(node.childForFieldName("operator")?.text ?? "")) return [];
    } else if ("fields" in p) return p.fields.map((f) => node.childForFieldName(f)).filter((n): n is Node => !!n);
    else if ("children" in p) return node.namedChildren;
    else return (node.childForFieldName(p.arms.in)?.namedChildren ?? []).flatMap((a) => (a.type === p.arms.arm ? [a.childForFieldName(p.arms.value)].filter((n): n is Node => !!n) : []));
  }
  return null;
}

/**
 * A node whose text is read piece after piece. Those that are open are kept in a list and not on the stack: a chain of
 * calls or a sum nests as deep as it is long.
 */
class Pieces {
  readonly left: Iterator<Node, undefined>;
  private out = "";
  private begun = false;

  /** `apart`: a space stands between any two. `end`: what is put behind them, the whole then trimmed. */
  constructor(parts: readonly Node[], private readonly apart: boolean, private readonly end: string | null) {
    this.left = parts.values();
  }

  /**
   * The next piece. Tokens are joined as written, with a space only where two words would fuse (`not name`), so
   * `request.args` stays one expression. PHP's `$name` is two tokens, `$` and `name`: no space after a bare sigil.
   */
  take(piece: string): void {
    const last = this.out.at(-1) ?? "";
    const fuse = /[\w$]/.test(last) && /^[\w$]/.test(piece) && !(last === "$" && !/[\w$]/.test(this.out.at(-2) ?? ""));
    if (this.apart ? this.begun : fuse) this.out += " ";
    this.begun = true;
    this.out += piece;
  }

  text(): string {
    return this.end === null ? this.out : `${this.out} ${this.end}`.trim();
  }
}

type Step = { line: number; note: string };

export type { TaintFacts } from "../../../types/analysis.js";
/** `pathSafe`: a file-name sanitizer on the way made this value safe for path-traversal sinks. */
type Taint = { line: number; path: Step[]; pathSafe?: true; hostFixed?: true };
/** The guards of a node that scope no branch (shared, never written to). */
const NO_SCOPED: Array<{ node: Node; names: string[]; reads: string[] }> = [];
/** How deep calls into the file's own functions are followed. */
const MAX_DEPTH = 2;

/** A statement that leaves the function or the iteration: the branch of a failed check ends there (a spec's `exit` adds its own). */
const EXIT_RE = /^(?:return|throw|raise|break|continue|abort|die|exit|panic|halt|next\s*\(|process\.exit|sys\.exit|os\.Exit|log\.Fatal)\b|\band\s+return\s*$/;
/** A node that only holds statements. Go has two of them for one branch: a `block`, and a `statement_list` in it. */
const BLOCK_RE = /block|suite|body|then|compound|statements|statement_list|clause/;

/** `if`, `elif`, `else if` node types (not `identifier` or `modifier`). */
const IF_TYPE_RE = /^(?:elif|else_if|if)(?:_|$)/;

/** The condition's roots a guard is looked for in: the `if`'s `condition` field, or what a spec's `condition` hook names. */
function conditionRoots(spec: TaintSpec, ifNode: Node): Node[] {
  if (spec.condition) return spec.condition(ifNode);
  const c = ifNode.childForFieldName("condition");
  return c ? [c] : [];
}

/** The deepest node of `root` that holds the text offset `at` (offsets relative to the root's own start). */
function deepestAt(root: Node, at: number): Node {
  let node = root;
  for (;;) {
    const next = node.children.find((c) => c.startIndex - root.startIndex <= at && at < c.endIndex - root.startIndex);
    if (!next) return node;
    node = next;
  }
}

/** A node that negates its operand: a unary or prefix node led by `!` or `not` (not `!=`, not a non-null `x!`). */
function negates(n: Node): boolean {
  return /unary|prefix|not_operator|logical_not/.test(n.type) && /^(?:!(?!=)|not\b)/.test(n.text);
}

/** `==`, `===` and `is` against `false` flip the polarity of the operand compared (`!=` does not). */
function comparesToFalse(parent: Node, child: Node): boolean {
  if (!/comparison|binary|equality/.test(parent.type)) return false;
  const operands = parent.namedChildren.filter((c) => c.type !== "comment");
  if (operands.length !== 2) return false;
  const other = operands[0]!.id === child.id ? operands[1]! : operands[0]!;
  if (!/^(?:false|False)$/.test(other.text)) return false;
  const op = parent.childForFieldName("operator")?.text ?? parent.children.find((c) => !c.isNamed)?.text ?? "";
  return /^(?:===?|is)$/.test(op);
}

/**
 * The root of `roots` (the first `count`, all by default) whose text covers the joined-condition offset `at` (roots are joined by
 * `; `, so each starts `len + 2` after the last), with its index, its start offset and its length; null when none does.
 */
function rootAt(roots: readonly Node[], at: number, count = roots.length): { root: Node; index: number; base: number; len: number } | null {
  let base = 0;
  for (let index = 0; index < count; index++) {
    const root = roots[index]!;
    const len = root.text.length;
    if (at < base + len) return { root, index, base, len };
    base += len + 2;
  }
  return null;
}

/**
 * The text offset where the flag a guard in an initializer binds is read by a later root (`if _, ok := allowed[x]; !ok`:
 * the guard is the lookup, its answer is `ok`, negated where `ok` is read), or null when the guard is not an initializer's.
 * `readGuards` reads the guard's polarity at this offset, in the same walk as every other guard.
 */
function boundFlagAt(roots: readonly Node[], at: number): number | null {
  const hit = rootAt(roots, at, roots.length - 1);
  if (!hit) return null;
  const { root, index, base, len } = hit;
  for (let n: Node | null = deepestAt(root, at - base); n; n = n.parent) {
    const left = n.childForFieldName("left");
    if (left) {
      const flag = (left.namedChildren.length ? left.namedChildren[left.namedChildren.length - 1]! : left).text;
      let next = base + len + 2;
      for (let j = index + 1; j < roots.length; j++) {
        const r = roots[j]!;
        const found = findName(r, flag);
        if (found !== null) return next + found;
        next += r.text.length + 2;
      }
      return null;
    }
    if (n.id === root.id) break;
  }
  return null;
}

/** The text offset (relative to `root`) of the first identifier node of `root` that spells `name`, or null. */
function findName(root: Node, name: string): number | null {
  if (root.childCount === 0) return root.text === name ? 0 : null;
  for (const c of root.children) {
    const hit = findName(c, name);
    if (hit !== null) return c.startIndex - root.startIndex + hit;
  }
  return null;
}

/** What a stop of `readGuards` reads: the guard's call, its polarity, or both. */
const READ_CALL = 1;
const READ_POLARITY = 2;

/** One guard call of a condition: the call (or comparison) it is, for reading the names it mentions, and whether it is negated. */
interface Guard { call: Node | null; negated: boolean }

/**
 * Whether the receiver of `call` holds a negation on its leftmost spine, through non-null, member, conditional-access and call
 * nodes: some grammars read `!x!.startsWith(…)` (TypeScript) and `!x?.StartsWith(…)` (C#) with the `!` inside the receiver. A
 * parenthesised receiver is its own expression and stops the descent.
 */
function receiverNegated(call: Node): boolean {
  let flipped = false;
  let n: Node | null = call.child(0);
  while (n && n.childCount > 0 && !/parenthesized/.test(n.type)) {
    if (negates(n)) {
      flipped = !flipped;
      n = n.namedChildren[0] ?? null;
    } else n = n.child(0);
  }
  return flipped;
}

/** A spec's own guard pattern compiled once with the `g` flag (the spec's regex is a constant, so the cache holds no per-file state). */
const GLOBAL_GUARD = new WeakMap<RegExp, RegExp>();
function globalOf(re: RegExp): RegExp {
  if (re.flags.includes("g")) return re;
  let g = GLOBAL_GUARD.get(re);
  if (!g) GLOBAL_GUARD.set(re, (g = new RegExp(re.source, `${re.flags}g`)));
  return g;
}

/**
 * Every guard call of the condition `roots` (`cond` is their text joined by `; `) with its polarity, read from the tree in one
 * walk: the parity of negating nodes from the root down is carried along the stack, so a guard costs its own work and not its
 * depth (a chain of ten thousand `&&` guards is one pass). A spec's own guard is read the same way when no shared shape is there.
 * A guard in an initializer is two stops of the same walk: its call is read where it is, its polarity where a later root reads
 * the flag it binds (`boundFlagAt`). At either kind of stop a `not in` counts at the nearest comparison only, the one whose
 * operand the stop is: an enclosing comparison tests that comparison's result, not the guard.
 */
function readGuards(roots: readonly Node[], cond: string, own: RegExp | undefined): Guard[] {
  let matches = [...cond.matchAll(GUARD_RE_ALL)];
  if (!matches.length && own) matches = [...cond.matchAll(globalOf(own))];
  if (!matches.length) return [];
  const out: Guard[] = new Array<Guard>(matches.length);
  const bases: number[] = [];
  let base = 0;
  for (const r of roots) {
    bases.push(base);
    base += r.text.length + 2;
  }
  const lastBase = bases[roots.length - 1] ?? 0;
  /** The walk's stops in text order: the guard read there, the offset, and what is read (`READ_CALL`, `READ_POLARITY` or both). */
  const stops: Array<{ i: number; at: number; read: number }> = [];
  matches.forEach((m, i) => {
    const at = m.index ?? 0;
    const flag = roots.length > 1 && at < lastBase ? boundFlagAt(roots, at) : null;
    if (flag === null) stops.push({ i, at, read: READ_CALL | READ_POLARITY });
    else {
      out[i] = { call: null, negated: false };
      stops.push({ i, at, read: READ_CALL }, { i, at: flag, read: READ_POLARITY });
    }
  });
  if (stops.length > matches.length) stops.sort((a, b) => a.at - b.at);
  let p = 0;
  for (let ri = 0; ri < roots.length && p < stops.length; ri++) {
    const root = roots[ri]!;
    const rootBase = bases[ri]!;
    const nodes: Node[] = [];
    const kids: Node[][] = [];
    const cursor: number[] = [];
    /** Parity of the negations and `false` comparisons from the root down to each stack level. */
    const parity: number[] = [];
    const flips: number[] = [];
    /** Where each level's climb stops: the node that is an argument of an enclosing call, or the root. */
    const bound: number[] = [];
    const callAt: number[] = [];
    const push = (n: Node): void => {
      const k = nodes.length;
      const parent = nodes[k - 1];
      const flip = parent && comparesToFalse(parent, n) ? 1 : 0;
      nodes.push(n);
      kids.push(n.children);
      cursor.push(0);
      parity.push((parity[k - 1] ?? 0) ^ (negates(n) ? 1 : 0) ^ flip);
      flips.push(flip);
      bound.push(parent && /argument/.test(parent.type) ? k : (bound[k - 1] ?? 0));
      callAt.push(/call|invocation/.test(n.type) ? k : (callAt[k - 1] ?? -1));
    };
    push(root);
    while (nodes.length && p < stops.length) {
      const k = nodes.length - 1;
      const n = nodes[k]!;
      if (n.childCount === 0 && cursor[k] === 0) {
        const end = rootBase + (n.endIndex - root.startIndex);
        while (p < stops.length && stops[p]!.at < end) {
          const { i, read } = stops[p++]!;
          const c = callAt[k]!;
          if (!(read & READ_POLARITY)) {
            out[i]!.call = c >= 0 ? nodes[c]! : (nodes[k - 1] ?? n);
            continue;
          }
          const b = bound[k]!;
          let negated = (parity[k]! ^ (b > 0 ? parity[b - 1]! : 0) ^ flips[b]!) === 1;
          if (/^in\s/.test(matches[i]![0])) {
            for (let j = k; j >= b; j--) {
              if (/comparison/.test(nodes[j]!.type)) {
                if (kids[j]!.some((c) => !c.isNamed && /^not\s+in$/.test(c.text))) negated = !negated;
                break;
              }
            }
          }
          if (!(read & READ_CALL)) {
            // A flag's stop: the call around the flag is not the guard, so its receiver is not the guard's either.
            out[i]!.negated = negated;
            continue;
          }
          if (c >= 0 && receiverNegated(nodes[c]!)) negated = !negated;
          out[i] = { call: c >= 0 ? nodes[c]! : (nodes[k - 1] ?? n), negated };
        }
      }
      if (cursor[k]! < kids[k]!.length) push(kids[k]![cursor[k]!++]!);
      else {
        nodes.pop(); kids.pop(); cursor.pop(); parity.pop(); flips.pop(); bound.pop(); callAt.pop();
      }
    }
  }
  return out.map((g) => g ?? { call: null, negated: false });
}

/**
 * Whether the guard that checks `name` is negated (`!valid(x)`, `not valid(x)`, `valid(x) === false`, `x not in ALLOWED`):
 * the guard call whose receiver or arguments mention `name` decides, else the first guard call. False when there is none.
 */
function polarityOf(guards: readonly Guard[], name?: string): boolean {
  if (name) {
    for (const g of guards) if (g.call && mentions(g.call.text, name)) return g.negated;
  }
  return guards[0]?.negated ?? false;
}

/** The polarity of the guard in `roots` that checks `name` (see `readGuards`, `polarityOf`). Exported for the whitespace timing test. */
export function negatedGuard(roots: readonly Node[], cond: string, own: RegExp | undefined, name?: string): boolean {
  return polarityOf(readGuards(roots, cond, own), name);
}

/** Whether the branch `n` leaves on its own (a statement of it, not of an `if` inside it, ends it). */
function exits(n: Node, extra?: RegExp): boolean {
  if (!BLOCK_RE.test(n.type)) {
    const text = n.text.trimStart();
    if (EXIT_RE.test(text) || extra?.test(text)) return true;
  }
  return BLOCK_RE.test(n.type) && n.namedChildren.some((c) => !IF_TYPE_RE.test(c.type) && exits(c, extra));
}

/**
 * A condition that checks a value before use: `safe_for_redirect(url)`,
 * `resolved.startsWith(root)`, `is_valid(x)`, `x in ALLOWED`, `commonpath`,
 * `IsPathWithinDirectory(root, name)`, `Regex.IsMatch(ext, pattern)`.
 * A tainted name such a condition mentions counts as checked from there on —
 * whether the `if` wraps the sink or exits early when the check fails.
 */
const GUARD_RE = /\b(?:\w*safe\w*|\w*[Vv]alid\w*|\w*[Aa]llowed\w*|\w*whitelist\w*|\w*[Ww]ithin\w*|\w*[Ii]nside\w*|startswith|startsWith|StartsWith|endswith|endsWith|EndsWith|commonpath|is_relative_to|isAbsolute|realpath|IsMatch|matches|preg_match)\s*\(|\bin\s+[A-Z_]{3,}\b|\.includes\s*\(/;
/** The same, global: `matchAll` clones it, so no state is shared. */
const GUARD_RE_ALL = new RegExp(GUARD_RE.source, "g");

/** The quotes of a string literal, with the letters or signs before them (`@"`, `r#"`, `"""`). */
const LITERAL_ENDS_RE = /^[@$\w]{0,3}#{0,3}["'`]+|["'`]+#{0,3}$/g;
/** Behind the scheme of a URL, out of or into a literal: its end, where the code itself states no host. */
const SCHEME_END_RE = /^[\s)}"'`+@$]*:\/\/(?![\w[])/;
/** Behind the host of a URL: the port, the path or what follows it. */
const HOST_END_RE = /^[\s)}"'`+@$]*[/?#:]/;

/** The first named node of `root` that begins at `at` or behind it. */
function firstNamedFrom(root: Node, at: number): Node | null {
  for (const child of root.namedChildren) {
    if (child.startIndex >= at) return child;
    const inner = child.endIndex > at ? firstNamedFrom(child, at) : null;
    if (inner) return inner;
  }
  return null;
}

/** Sinks that send the request to a host (redirect, outbound URL): a value whose host the code fixed (`TaintSpec.leadingOperand`) does not reach them. */
const HOST_CATEGORIES: ReadonlySet<SecurityCategory> = new Set<SecurityCategory>(["open-redirect", "ssrf"]);

export interface TaintSink {
  callee: RegExp;
  /** Which argument carries the danger (0 = first). */
  arg?: number;
  category: SecurityCategory;
  cwe: string;
  /** What reaches it, for the message: "the SQL text", "the command". */
  what: string;
  /** The call's arguments must satisfy this for the sink to apply (`exec.Command("sh", "-c", x)`: a shell). */
  when?(args: Node[]): boolean;
}

/** Every request handler in `tree`, followed from its request input to the sinks. */
export function handlerTaint(tree: Tree, spec: TaintSpec, filePath: string, facts?: TaintFacts): SecurityIssue[] {
  const out: SecurityIssue[] = [];
  const seen = new Set<string>();
  // The file's functions by name, for following input into a helper.
  const byName = new Map<string, Node[]>();
  // Every function node in source order, collected by the one walk of the tree the handler pass and the summary pass share.
  const functions: Node[] = [];
  walkNamedNodes(tree.rootNode, (node) => {
    if (spec.functionTypes.has(node.type)) {
      functions.push(node);
      const name = functionNameOf(node, spec);
      if (name) (byName.get(name) ?? byName.set(name, []).get(name)!).push(node);
    }
  });
  const ctx: FileContext = { spec, filePath, byName, summaries: new Map(), ...(facts ? { facts } : {}) };
  for (const node of functions) {
    const handler = spec.handler(node);
    if (!handler) continue;
    const params = handler.taintedParams;
    for (const issue of taintFunction(node, new Map(params.map((p) => [p, null])), ctx, 0)) {
      const key = `${issue.line}\u0000${issue.category}`;
      if (!seen.has(key)) {
        seen.add(key);
        // One step is the line of the finding.
        const { flow, ...alone } = issue;
        out.push(flow && flow.length > 1 ? issue : alone);
      }
    }
  }
  if (facts) summarize(functions, ctx, facts);
  return out;
}

/** Each function that is not a handler: which of its parameters reach a sink, for callers in other files. */
function summarize(functions: readonly Node[], ctx: FileContext, facts: TaintFacts): void {
  const { spec } = ctx;
  for (const node of functions) {
    if (!spec.handler(node)) {
      const name = functionNameOf(node, spec);
      const all = (spec.paramNames ?? defaultParamNames)(node);
      const params = all.filter((p) => !/^(?:self|cls|this)$/.test(p));
      if (name && params.length > 0) {
        const seeds = new Map<string, Taint>(params.map((p) => {
          const line = node.startPosition.row + 1;
          return [p, { line, path: [{ line, note: `parameter ${p}` }] }];
        }));
        const sinks: TaintFacts["summaries"][number]["sinks"] = [];
        for (const issue of taintFunction(node, seeds, { ...ctx, facts: undefined }, 1)) {
          const [start, ...steps] = issue.flow ?? [];
          // What stands on the line of the function itself is told in the note of the parameter.
          const [, p, onItsLine] = /^parameter ([^\s;]+)(?:; ([\s\S]+))?/.exec(start?.note ?? "") ?? [];
          // As an argument position: a method's `self`/`cls` is its receiver, not an argument.
          const index = p ? all.indexOf(p) - (/^(?:self|cls)$/.test(all[0] ?? "") ? 1 : 0) : -1;
          if (index < 0) continue;
          const sinkNote = (steps[steps.length - 1] ?? start!).note;
          sinks.push({ param: index, line: issue.line, category: issue.category, cwe: issue.cwe ?? "", what: /reaches (.+?) of /.exec(sinkNote)?.[1] ?? "a sink", callee: /of (\S+)\(\)/.exec(sinkNote)?.[1] ?? "", path: onItsLine ? [{ line: start!.line, note: onItsLine }, ...steps] : steps });
        }
        const holder = spec.held?.holder(node);
        if (sinks.length) facts.summaries.push({ name, line: (holder ?? node).startPosition.row + 1, ...(holder ? { exact: true as const } : {}), sinks });
      }
    }
  }
}

interface FileContext {
  spec: TaintSpec;
  filePath: string;
  byName: Map<string, Node[]>;
  /** Per function and tainted-parameter set: its findings and whether it returns taint. */
  summaries: Map<string, { issues: SecurityIssue[]; returns: Taint | null }>;
  /** Where calls into other files are recorded (handlers only). */
  facts?: TaintFacts;
}

/** The name other functions call `fn` by. */
function functionNameOf(fn: Node, spec: TaintSpec): string | null {
  if (spec.functionName) return spec.functionName(fn);
  return fn.childForFieldName("name")?.text ?? null;
}

/** Parameter names in order, read off the parameter list whatever the grammar calls its parts. */
function defaultParamNames(fn: Node): string[] {
  const list = fn.childForFieldName("parameters") ?? fn.namedChildren.find((c) => /parameters|parameter_list/.test(c.type));
  const nameOf = (p: Node): string | null => {
    if (p.type === "identifier" || p.type === "variable_name") return p.text;
    const named = p.childForFieldName("name") ?? p.childForFieldName("pattern");
    if (named) return nameOf(named) ?? named.text;
    for (const c of p.namedChildren) {
      if (c.type === "identifier" || c.type === "variable_name") return c.text;
    }
    return null;
  };
  return (list?.namedChildren ?? []).filter((p) => !/comment|decorator|annotation|modifiers?$/.test(p.type)).map(nameOf).filter((n): n is string => !!n);
}

/** The nodes that are one name in a parameter, whatever the grammar. */
const PARAM_NAME_TYPES: ReadonlySet<string> = new Set(["identifier", "simple_identifier", "variable_name", "implicit_parameter", "shorthand_property_identifier_pattern", "shorthand_field_identifier"]);
/** A list of parameters, never one of type parameters. */
const PARAM_LIST_RE = /^(?!type_)\w*parameters$|parameter_list$/;
/** A call, with what it is made on and its arguments. */
const CALL_TYPE_RE = /(?:^|_)(?:call|invocation)(?:_expression)?$/;
const ARGUMENT_LIST_RE = /argument(?:s|_list)$/;

/** Every name a parameter (or a list of them) binds, those in a pattern too: never a type, a default value or an annotation. */
function boundParams(node: Node): string[] {
  if (PARAM_NAME_TYPES.has(node.type)) return [node.text];
  if (/attribute|annotation|modifier/.test(node.type)) return [];
  const pattern = node.childForFieldName("pattern");
  if (pattern) return boundParams(pattern);
  const named = PARAM_LIST_RE.test(node.type) ? [] : node.childrenForFieldName("name").filter((n): n is Node => !!n);
  if (named.length) return named.flatMap(boundParams);
  const type = node.childForFieldName("type");
  const out: string[] = [];
  let isDefault = false;
  for (const c of node.children) {
    if (c.type === "=" || c.type === ",") isDefault = c.type === "=";
    else if (c.isNamed && !isDefault && c.id !== type?.id) out.push(...boundParams(c));
  }
  return out;
}

/** The names a nested function binds as its parameters. One whose default is the outer value (`lambda kit=kit: …`) still is that value. */
function ownParams(fn: Node): string[] {
  const list = fn.childForFieldName("parameters") ?? fn.childForFieldName("parameter") ?? fn.namedChildren.find((c) => PARAM_LIST_RE.test(c.type));
  if (!list) return [];
  return (PARAM_LIST_RE.test(list.type) ? list.namedChildren : [list]).flatMap((param) => {
    const names = boundParams(param);
    const at = param.text.indexOf("=");
    return at < 0 ? names : names.filter((name) => !mentions(param.text.slice(at + 1), name));
  });
}

/**
 * Follow taint through `fn`. `params` are its tainted parameters, each with
 * the path that brought taint to it (null: a handler's request parameter).
 */
function taintFunction(fn: Node, params: ReadonlyMap<string, Taint | null>, ctx: FileContext, depth: number, returns?: { out: Taint | null }): SecurityIssue[] {
  const { spec, filePath } = ctx;
  const body = fn.childForFieldName("body") ?? fn;
  const stringTypes = spec.stringTypes ? new Set([...STRING_CONTAINERS, ...spec.stringTypes]) : STRING_CONTAINERS;
  const interpolations = spec.interpolationTypes ? new Set([...INTERPOLATIONS, ...spec.interpolationTypes]) : INTERPOLATIONS;
  const fnLine = fn.startPosition.row + 1;
  /** The line a parameter is declared on: its name in the signature, not the function's first line (an annotation). */
  const paramLine = (name: string): number => {
    const find = (n: Node): Node | null => {
      if (n.id === body.id) return null;
      if (n.childCount === 0 ? n.text === name : (n.type === "variable_name" && n.text === name)) return n;
      for (const c of n.children) {
        const hit = find(c);
        if (hit) return hit;
      }
      return null;
    };
    return (find(fn)?.startPosition.row ?? fn.startPosition.row) + 1;
  };
  /** Each tainted name: where its taint comes from, and the steps that carried it there. */
  const tainted = new Map<string, Taint>([...params].map(([p, from]) => {
    if (from) return [p, from];
    const line = paramLine(p);
    return [p, { line, path: [{ line, note: `request parameter ${p}` }] }];
  }));
  const returnTypes = spec.returnTypes ?? RETURN_TYPES;
  const issues: SecurityIssue[] = [];
  // The line of the statement being read: a request read counts from there.
  let sourceLine = 0;
  /** The request reads a condition checked (`spec.sourceReads`), keyed by `readKey`. */
  const guardedReads = new Set<string>();
  /** The names a guard cleared (a sink on one is "guarded", not merely untainted), see `guarded`. */
  const clearedByGuard = new Set<string>();
  /** A guard checked `name`: it is no longer tainted, and a sink on it counts as guarded. */
  const clear = (name: string): void => {
    tainted.delete(name);
    clearedByGuard.add(name);
  };
  /** Whether a name a guard cleared appears in `text`. */
  const anyCleared = (text: string): boolean => {
    for (const n of clearedByGuard) if (mentions(text, n)) return true;
    return false;
  };
  /** Whether every request input in `raw` is a read a condition checked, so no other source is left. */
  const checkedOnly = (raw: string): boolean => {
    if (!guardedReads.size || !spec.sourceReads) return false;
    const reads = raw.match(spec.sourceReads);
    return !!reads && reads.length > 0 && reads.every((r) => guardedReads.has(readKey(r))) && !spec.source.test(raw.replace(spec.sourceReads, ""));
  };
  /**
   * Where the taint in `text` (a node's `codeText`, `raw` its source) comes from and how it got here, or null when it
   * carries none.
   */
  const isTainted = (text: string, raw?: string): Taint | null => {
    if (spec.source.test(text) && !(raw !== undefined && checkedOnly(raw))) {
      return { line: sourceLine, path: [{ line: sourceLine, note: "request input read here" }] };
    }
    for (const [name, t] of tainted) if (mentions(text, name)) return t;
    return null;
  };

  /** Whether `text` starts with a file-name sanitizer call. */
  const isFileName = (text: string): boolean => (spec.fileNameSanitizers ?? []).some((p) => p.call.test(text));
  const partialOf = (n: Node): boolean => isFileName(n.text);
  const isPartial = (callee: string): boolean => isFileName(`${callee}(`);
  /**
   * `from` as the value of `n`, path-safe when a file-name sanitizer wraps `n` whole, or sits inside it
   * with every tainted part passing through (`path.join(root, path.basename(name))`).
   */
  const through = (from: Taint | null, n: Node): Taint | null => {
    if (!from || !spec.fileNameSanitizers?.length) return from;
    let safe = partialOf(n);
    if (!safe) {
      let inner = false;
      walkNamedNodes(n, (c) => {
        if (!spec.call(c) || !partialOf(c)) return;
        inner = true;
        return SKIP;
      });
      safe = inner && isTainted(codeText(n, true)) === null;
    }
    return safe ? { ...from, pathSafe: true } : from;
  };
  /**
   * A node's text with string literal contents left out and interpolations
   * kept (`"… WHERE name = %s"` names no variable, `f"… {name}"` does), and
   * with the arguments of calls that do not propagate taint dropped (their
   * callee, receiver included, is kept).
   */
  const codeText = (whole: Node, stripPartial = false): string => {
    const open: Pieces[] = [];
    for (let code = pieceOf(whole, stripPartial); ; ) {
      if (typeof code === "object") open.push(code);
      else if (open.length === 0) return code;
      else open.at(-1)!.take(code);
      const next = open.at(-1)!.left.next();
      code = next.done ? open.pop()!.text() : pieceOf(next.value, stripPartial);
    }
  };
  /** The {@link codeText} of a node, or the nodes it is put together of. */
  const pieceOf = (n: Node, stripPartial: boolean): string | Pieces => {
    if (spec.bound?.(n)) return "";
    const parts = spec.valueParts ? valueOf(n, spec.valueParts) : null;
    if (parts) return new Pieces(parts, true, "");
    if (stringTypes.has(n.type)) return new Pieces(n.namedChildren.filter((c) => interpolations.has(c.type)), true, spec.stringReads?.(n) || null);
    if (n.childCount === 0) return n.text;
    // A sanitizer anywhere in an expression cleans what it wraps (`build_sql(int(request.GET["n"]))`);
    // with `stripPartial`, so do the partial ones (what is left is what they did not wrap).
    if (spec.call(n) && (spec.sanitizer.test(n.text) || (stripPartial && partialOf(n)))) return "";
    const call = spec.call(n);
    if (call && !spec.propagator.test(call.callee) && !isPartial(call.callee) && !spec.source.test(n.text)) {
      // A helper of this file that returns a tainted argument carries it.
      const carried = helperReturn(call);
      return carried ? `${call.callee} ${carried}` : call.callee;
    }
    return new Pieces(n.children, false, null);
  };

  /** Whether `value` is a concatenation led by something the request does not control (`TaintSpec.leadingOperand`). */
  const fixesHost = (value: Node): boolean => {
    const lead = spec.leadingOperand?.(value);
    if (!lead) return false;
    if (isTainted(codeText(lead)) !== null) return false;
    // A literal that ends before the host (`""`, `"/"`, `"//"`, `@"https://"`) leaves the host to the request.
    if (/^(?:[a-z][a-z0-9+.-]*:)?[/\\]{0,2}$/i.test(lead.text.replace(LITERAL_ENDS_RE, "").trim())) return false;
    // `scheme + "://" + host`, `"#{scheme}://#{host}/clubs"`: the lead is the scheme, and the host is the value behind it.
    const behind = (at: number): string => value.text.slice(at - value.startIndex);
    const scheme = SCHEME_END_RE.exec(behind(lead.endIndex));
    if (!scheme) return true;
    const host = firstNamedFrom(value, lead.endIndex + scheme[0].length);
    return host !== null && isTainted(codeText(host)) === null && HOST_END_RE.test(behind(host.endIndex));
  };

  /** The one function of this file a call names, and how its arguments map onto its parameters. */
  const calleeOf = (call: { callee: string; args: Node[] }): { fn: Node; params: string[]; offset: number } | null => {
    if (depth >= MAX_DEPTH) return null;
    const leaf = call.callee.split(/[.:>\\]+/).pop() ?? "";
    const named = (ctx.byName.get(leaf) ?? []).filter((f) => f.id !== fn.id && !spec.handler(f));
    // What this very name holds is that function, whatever other one has the name too.
    const holders = named.map((f) => spec.held?.holder(f));
    const called = named.filter((_, i) => holders[i] && spec.held!.isCalled(fn, call.callee, holders[i]));
    const cands = called.length ? called : named.filter((_, i) => !holders[i]);
    if (cands.length !== 1) return null;
    const target = cands[0]!;
    const params = (spec.paramNames ?? defaultParamNames)(target);
    // `self.lookup(id)`: the method's first parameter is the receiver.
    const offset = /^(?:self|cls)$/.test(params[0] ?? "") && /^(?:self|cls)\./.test(call.callee) ? 1 : 0;
    return { fn: target, params, offset };
  };
  /** Follow tainted arguments into a helper; its findings and whether it returns taint, memoized. */
  const follow = (call: { callee: string; args: Node[] }, line: number): { issues: SecurityIssue[]; returns: Taint | null } | null => {
    const target = calleeOf(call);
    if (!target) return null;
    const into = new Map<string, Taint>();
    call.args.forEach((arg, i) => {
      const param = target.params[i + target.offset];
      if (!param || spec.sanitizer.test(arg.text)) return;
      const from = through(isTainted(codeText(arg), arg.text), arg);
      if (from) into.set(param, { ...from, path: [...from.path, { line, note: `passed to ${call.callee}() as ${param}` }] });
    });
    if (into.size === 0) return null;
    const key = `${target.fn.id}\u0000${[...into].map(([p, t]) => `${p}${t.pathSafe ? "/safe" : ""}`).sort().join(",")}`;
    const memo = ctx.summaries.get(key);
    if (memo) return memo;
    const ret = { out: null as Taint | null };
    ctx.summaries.set(key, { issues: [], returns: null }); // a recursive call sees nothing
    const summary = { issues: taintFunction(target.fn, into, ctx, depth + 1, ret), returns: ret.out };
    ctx.summaries.set(key, summary);
    return summary;
  };
  /** The tainted name a helper's result carries, for `codeText`: a parameter it returns. */
  const helperReturn = (call: { callee: string; args: Node[] }): string | null => {
    const s = follow(call, sourceLine);
    if (!s?.returns) return null;
    const name = `__returned_${sourceLine}_${s.returns.line}`;
    tainted.set(name, { line: s.returns.line, path: [...s.returns.path, { line: sourceLine, note: `returned by ${call.callee}()` }] });
    return name;
  };

  const isFunction = (n: Node): boolean => spec.functionTypes.has(n.type) || !!spec.lambdaTypes?.has(n.type);
  /**
   * Whether a nested function gets the outer value `name` as its parameter of that name: from what the call it is
   * handed to is made on (`kit.split(",").forEach((kit) => …)`), because it stands behind the function there (`map(lambda kit: …, kit)`,
   * `list.reduce((kit, bay) => …, kit)`), or because the function is called at once with it (`(function (kit) { … })(kit)`).
   */
  const isHandedIn = (inner: Node, name: string): boolean => {
    let part = inner;
    for (let up = inner.parent; up && !isFunction(up); part = up, up = up.parent) {
      if (ARGUMENT_LIST_RE.test(up.type) && up.children.some((c) => c.startIndex >= part.endIndex && c.text === name)) return true;
      if (!CALL_TYPE_RE.test(up.type)) continue;
      const beside = up.children.filter((c) => c.id !== part.id);
      const before = beside.filter((c) => c.endIndex <= part.startIndex);
      if (!before.length) return beside.some((c) => mentions(codeText(c), name));
      return /[\w$]+/.exec(before[0]!.text)?.[0] === name;
    }
    return false;
  };
  /** What is still to be read, the next last: a node, or what is done between two nodes. */
  const open: Array<Node | (() => void)> = [];
  /** Walk a nested function: a name that is its own parameter is not the outer one in it, and is again behind it. */
  const walkInner = (inner: Node): void => {
    const isOf = (name: string, param: string): boolean => name === param || name.startsWith(`${param}.`);
    const params = ownParams(inner);
    if (!params.length) {
      pushReversed(open, inner.namedChildren);
      return;
    }
    const known = [...tainted.keys(), ...clearedByGuard];
    const own = params.filter((param) => !known.some((name) => isOf(name, param)) || !isHandedIn(inner, param));
    const isOwn = (name: string): boolean => own.some((param) => isOf(name, param));
    const outer = [...tainted].filter(([name]) => isOwn(name));
    const cleared = [...clearedByGuard].filter(isOwn);
    const drop = (): void => {
      for (const name of [...tainted.keys()].filter(isOwn)) tainted.delete(name);
      for (const name of [...clearedByGuard].filter(isOwn)) clearedByGuard.delete(name);
    };
    drop();
    open.push(() => {
      drop();
      for (const [name, from] of outer) tainted.set(name, from);
      for (const name of cleared) clearedByGuard.add(name);
    });
    pushReversed(open, inner.namedChildren);
  };

  /** Binds the names of an assignment to what its value carries. */
  const bind = (node: Node, a: NonNullable<ReturnType<TaintSpec["assignment"]>>): void => {
    sourceLine = node.startPosition.row + 1;
    const raw = spec.sanitizer.test(a.value.text) ? null : through(isTainted(codeText(a.value), a.value.text), a.value);
    const from = raw && fixesHost(a.value) ? { ...raw, hostFixed: true as const } : raw;
    for (const n of a.names) {
      if (from === null) {
        // `q += clean` keeps what `q` carried.
        if (!a.keep) tainted.delete(n);
        continue;
      }
      const last = from.path[from.path.length - 1];
      const step = { line: sourceLine, note: `${n} carries it` };
      tainted.set(n, { ...from, path: last?.line === sourceLine ? [...from.path.slice(0, -1), { line: sourceLine, note: `${last.note}; ${n} carries it` }] : [...from.path, step] });
    }
  };

  const read = (node: Node): void => {
    if (returns && returnTypes.has(node.type)) {
      const value = node.namedChildren[0];
      const from = value ? isTainted(codeText(value)) : null;
      if (from && !returns.out) returns.out = from;
    }
    // Nested handlers are their own.
    if (node.id !== fn.id && isFunction(node)) {
      if (!spec.functionTypes.has(node.type) || !spec.handler(node)) walkInner(node);
      return;
    }
    const bound = spec.binds?.(node, fn);
    if (bound?.length) {
      const line = node.startPosition.row + 1;
      for (const n of bound) tainted.set(n, { line, path: [{ line, note: `request body bound into ${n}` }] });
    }
    // A guard clears what it checks: for the rest of the body when it is a negated check whose failing branch leaves,
    // otherwise only inside the branch the check holds in (`scoped`, cleared around that child's walk below).
    let scoped: Array<{ node: Node; names: string[]; reads: string[] }> = NO_SCOPED;
    if (spec.ifTypes.has(node.type)) {
      const roots = conditionRoots(spec, node);
      const cond = roots.map((r) => r.text).join("; ");
      if (GUARD_RE.test(cond) || spec.guard?.test(cond)) {
        // A modifier form (`return if valid?(x)`) has the statement as `body`: `if` is positive, `unless` negated.
        const then = node.childForFieldName("consequence") ?? node.childForFieldName("body");
        const unless = /unless/.test(node.type);
        const names = [...tainted.keys()].filter((name) => mentions(cond, name));
        const guards = readGuards(roots, cond, spec.guard);
        const polarity = new Map(names.map((n) => [n, unless || polarityOf(guards, n)] as const));
        const reads = spec.sourceReads ? (cond.match(spec.sourceReads) ?? []).map(readKey) : [];
        const readsNegated = unless || polarityOf(guards);
        // Each name takes the polarity of the guard that checks it.
        for (const negated of [true, false]) {
          const group = names.filter((n) => polarity.get(n) === negated);
          const groupReads = readsNegated === negated ? reads : [];
          if (!group.length && !groupReads.length) continue;
          // No branch to read (a grammar without the field) keeps the whole body; a positive check never leaves it cleared.
          const restOfBody = !then || (negated && exits(then, spec.exit));
          const holds = restOfBody ? null : negated ? node.childForFieldName("alternative") : then;
          if (restOfBody) {
            for (const name of group) clear(name);
            for (const k of groupReads) guardedReads.add(k);
          } else if (holds) {
            if (scoped === NO_SCOPED) scoped = [];
            scoped.push({ node: holds, names: group, reads: groupReads.filter((k) => !guardedReads.has(k)) });
          }
        }
      }
    }
    const a = spec.assignment(node);
    if (a) {
      // The value is evaluated before the names are bound: calls inside it first.
      open.push(() => bind(node, a), a.value);
      return;
    }
    const c = spec.call(node);
    if (c) {
      sourceLine = node.startPosition.row + 1;
      for (const sink of spec.sinks) {
        if (!sink.callee.test(c.callee)) continue;
        const arg = c.args[sink.arg ?? 0];
        if (!arg || spec.sanitizer.test(arg.text) || (sink.when && !sink.when(c.args))) continue;
        const direct = through(isTainted(codeText(arg), arg.text), arg);
        const from = direct && fixesHost(arg) ? { ...direct, hostFixed: true as const } : direct;
        // A guard cleared what this sink takes: the pattern rule on the same line defers to that.
        if (from === null && ctx.facts && depth === 0 && anyCleared(arg.text)) {
          (ctx.facts.guarded ??= []).push({ line: node.startPosition.row + 1, category: sink.category });
        }
        if (from === null || (from.pathSafe && sink.category === "path-traversal")) continue;
        if (from.hostFixed && HOST_CATEGORIES.has(sink.category)) continue;
        const line = node.startPosition.row + 1;
        const sinkNote = `reaches ${sink.what} of ${c.callee}()`;
        const flow = from.path[from.path.length - 1]?.line === line
          ? [...from.path.slice(0, -1), { line, note: `${from.path[from.path.length - 1]!.note}; ${sinkNote}` }]
          : [...from.path, { line, note: sinkNote }];
        issues.push({
          category: sink.category,
          severity: "high",
          message: `Request input${from.line !== line ? ` (from line ${from.line})` : ""} reaches ${sink.what} of ${c.callee}() unsanitized.`,
          filePath,
          line,
          snippet: cutText(node.text.split("\n")[0]!.trim(), 100),
          cwe: sink.cwe,
          flow,
        });
        break;
      }
      // Input passed to a helper of this file: what it reaches there.
      if (!spec.sinks.some((s) => s.callee.test(c.callee))) {
        const s = follow(c, node.startPosition.row + 1);
        if (s) issues.push(...s.issues);
        // A function another file declares: recorded for the project pass (handlers' own calls only).
        else if (ctx.facts && depth === 0 && !calleeOf(c) && !spec.propagator.test(c.callee) && !spec.sanitizer.test(node.text)) {
          const line = node.startPosition.row + 1;
          const args = c.args.flatMap((arg, index) => {
            if (spec.sanitizer.test(arg.text) || partialOf(arg)) return [];
            const from = isTainted(codeText(arg), arg.text);
            return from ? [{ index, from: from.line, path: from.path }] : [];
          });
          if (args.length) ctx.facts.calls.push({ line, column: node.startPosition.column, callee: c.callee, args });
        }
      }
    }
    if (!scoped.length) {
      pushReversed(open, node.namedChildren);
      return;
    }
    for (const child of [...node.namedChildren].reverse()) {
      const own = scoped.filter((sc) => sc.node.id === child.id);
      if (!own.length) {
        open.push(child);
        continue;
      }
      // The check holds inside this branch only: cleared just around its walk, tainted again after unless the branch rebound the name.
      const saved = new Map<string, Taint>();
      const leave = (): void => {
        for (const [name, t] of saved) {
          clearedByGuard.delete(name);
          if (!tainted.has(name)) tainted.set(name, t);
        }
        for (const sc of own) for (const k of sc.reads) guardedReads.delete(k);
      };
      const enter = (): void => {
        for (const sc of own) {
          for (const name of sc.names) {
            const t = tainted.get(name);
            if (!t) continue;
            saved.set(name, t);
            clear(name);
          }
          for (const k of sc.reads) guardedReads.add(k);
        }
      };
      open.push(leave, child, enter);
    }
  };
  open.push(body);
  for (let next = open.pop(); next; next = open.pop()) {
    if (typeof next === "function") next();
    else read(next);
  }
  return issues;
}

const RETURN_TYPES: ReadonlySet<string> = new Set(["return_statement"]);

/** String containers whose interpolations are code (`f"…{x}…"`, `` `…${x}…` ``). */
const STRING_CONTAINERS: ReadonlySet<string> = new Set(["string", "template_string", "concatenated_string"]);
const INTERPOLATIONS: ReadonlySet<string> = new Set(["interpolation", "template_substitution", "string"]);

/**
 * Whether `text` mentions the variable `name` — not as another name's member
 * (`obj.name`). A sigil name (PHP's `$id`) is never a member: a `.` before it
 * is concatenation.
 */
function mentions(text: string, name: string): boolean {
  if (name === "") return new RegExp(`(?<![\\w$.])(?![\\w$])`).test(text);
  const sigil = name.startsWith("$");
  // `(?<![\w$.])name(?![\w$])` by occurrence: asked of every tainted name in every statement, so no pattern is built per name.
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1)) {
    if (at > 0) {
      const before = text.charCodeAt(at - 1);
      if (isIdentCode(before) || (!sigil && before === 46)) continue;
    }
    const after = text.charCodeAt(at + name.length);
    if (after === after && isIdentCode(after)) continue;
    return true;
  }
  return false;
}

/** `[\w$]`: a letter, digit, underscore or dollar sign. */
function isIdentCode(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122) || c === 36;
}

/** A request read as text, one spelling of the quotes (`params["id"]` and `params['id']` are one read, `params["name"]` another). */
function readKey(read: string): string {
  return read.replace(/["'`]/g, "'").replace(/\s+/g, "");
}

/** The identifiers a binding target names (`x`, `a, b`, `{ id, name: n }`, `[first]`). */
export function boundIdentifiers(target: Node | null): string[] {
  const out: string[] = [];
  for (const open = [target]; open.length > 0; ) {
    const node = open.pop();
    if (!node) continue;
    if (node.type === "identifier" || node.type === "shorthand_property_identifier_pattern") out.push(node.text);
    else if (node.type === "pair_pattern") open.push(node.childForFieldName("value"));
    else for (let i = node.namedChildCount - 1; i >= 0; i--) open.push(node.namedChildren[i]!);
  }
  return out;
}
