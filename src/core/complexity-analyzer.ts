import type { FunctionInfo, ClassInfo, ComplexityInfo, FileComplexityInfo, Language } from "../types/analysis.js";
import type { TSTree, TSNode } from "../parsers/parser-manager.js";
import type { LanguageComplexitySpec } from "../types/language-plugin.js";
import { complexityFor, pluginFor } from "../extractors/registry.js";
import { DEFAULT_COMPLEXITY } from "../extractors/shared/complexity-defaults.js";
import { isHandedOnName } from "../extractors/shared/call-graph.js";
import { SKIP, walkNodesWith } from "../extractors/shared/tree-walk.js";

/** Branch-structure metrics for one function body. */
interface BodyMetrics {
  /** Branch nodes + logical operators — cyclomatic is 1 + this. */
  branches: number;
  /** Cognitive complexity (see `ComplexityInfo.cognitive`). */
  cognitive: number;
  /** Deepest branch nesting level (0 when the body has no branch). */
  nestingDepth: number;
}

/**
 * `else if` / `elif` continuations: a branch whose own node type, or whose
 * parent's, is an else-flavoured clause. Sonar counts these +1 with no nesting
 * penalty and does not deepen nesting for their bodies — they continue the
 * `if` rather than nest inside it. Tree-sitter grammars spell this either as a
 * dedicated clause node (Python `elif_clause`, PHP `else_if_clause`) or as an
 * `if_statement` sitting directly under an `else_clause` (TS/JS, C#, Java).
 */
const ELSE_LIKE = /^else|^elif|else_if|elseif/;

/** The parts of a syntax node the branch rule reads — a parse tree's node or a synthesized one. */
interface BranchCountedNode {
  readonly type: string;
  readonly text: string;
  readonly isNamed: boolean;
  readonly childCount: number;
  readonly children: readonly BranchCountedNode[];
  childForFieldName(fieldName: string): BranchCountedNode | null;
}

/**
 * Logical operators `n` itself writes, each one cyclomatic branch: the
 * `operator` field of a `binary_expression` / `boolean_operator`, or the token
 * children of a `spec.logicalOpNodes` chain (`build && deploy || rollback` —
 * unnamed in the shell's `list`, a named leaf in F#'s `infix_op`). Children
 * are not descended into.
 */
export function logicalOperatorsAt(n: BranchCountedNode, spec: LanguageComplexitySpec): number {
  const type = n.type;
  const opField = type === "binary_expression" || type === "boolean_operator" ? n.childForFieldName("operator") : null;
  if (opField) return spec.logicalOps.has(opField.text) ? 1 : 0;
  if (spec.logicalOpNodes?.has(type) !== true) return 0;
  let count = 0;
  for (const child of n.children) {
    const op = child.isNamed ? (child.childCount === 0 ? child.text : "") : child.type;
    if (spec.logicalOps.has(op)) count++;
  }
  return count;
}

/**
 * Cyclomatic branches `n` itself adds — a branch node, plus its logical
 * operators. The one rule the metric and the control-flow graph both count by,
 * so the two cannot drift apart on what a branch is.
 */
export function branchesAt(n: BranchCountedNode, spec: LanguageComplexitySpec): number {
  return (spec.branchNodes.has(n.type) ? 1 : 0) + logicalOperatorsAt(n, spec);
}

/**
 * Walk a function body once, measuring cyclomatic branches, cognitive
 * complexity and nesting depth together.
 *
 * Cognitive rules (an approximation of SonarSource's specification, sharing
 * the cyclomatic branch table so the two never disagree on WHAT a branch is):
 *  - a branch node adds 1 + its nesting depth, and deepens nesting for its
 *    children;
 *  - an else-like continuation adds 1 and does not deepen nesting;
 *  - a logical operator adds 1 (the cyclomatic rule; Sonar would collapse a
 *    run of identical operators into one — accepted simplification);
 *  - a nested function / lambda (`spec.nestingNodes`) deepens nesting without
 *    adding anything itself. The function's OWN node is exempt: `findBodyNode`
 *    may hand back an enclosing node (the `program` when the function fills the
 *    file, a class body, …), so the first nesting node that starts on the
 *    declaration row is taken to be the function and not charged;
 *  - a function literal inside a parameter list (`read = (p) => { try … }`, a
 *    Python `lambda`, a Kotlin lambda default) is its own function: its
 *    branches are not its owner's — the graph never draws a parameter list, so
 *    the two numbers would otherwise disagree (`spec.parameterListNodes`).
 */
function measureBody(root: TSNode, declRow: number, spec: LanguageComplexitySpec): BodyMetrics {
  const branchSet = spec.branchNodes;
  const nestingSet = spec.nestingNodes;
  const parameterLists = spec.parameterListNodes;
  const m: BodyMetrics = { branches: 0, cognitive: 0, nestingDepth: 0 };
  let selfSeen = false;

  walkNodesWith<{ depth: number; parentType: string | null; inParameters: boolean }>(root, { depth: 0, parentType: null, inParameters: false }, (n, { depth, parentType, inParameters }) => {
    let childDepth = depth;
    const type = n.type;
    // A function written as a parameter's default is not this function's.
    if (inParameters && nestingSet !== undefined && nestingSet.has(type)) return SKIP;
    const parametersBelow = inParameters || (parameterLists !== undefined && parameterLists.has(type));

    if (branchSet.has(type)) {
      m.branches++;
      const continuation = ELSE_LIKE.test(type) || (parentType !== null && ELSE_LIKE.test(parentType));
      if (continuation) {
        m.cognitive += 1;
      } else {
        m.cognitive += 1 + depth;
        childDepth = depth + 1;
        if (childDepth > m.nestingDepth) m.nestingDepth = childDepth;
      }
    } else if (nestingSet !== undefined && nestingSet.has(type)) {
      if (!selfSeen && n.startPosition.row === declRow) {
        selfSeen = true; // the function being measured
      } else {
        childDepth = depth + 1;
      }
    }

    // Logical operators in binary expressions count as a branch (cyclomatic)
    // and as one cognitive increment.
    const operators = logicalOperatorsAt(n, spec);
    m.branches += operators;
    m.cognitive += operators;
    return { depth: childDepth, parentType: type, inParameters: parametersBelow };
  });
  return m;
}

/**
 * Find the AST node covering a given line range.
 *
 * `endRow` memoizes `Node.endPosition` lookups (a WASM call per access,
 * unlike the free `startPosition` field) across the repeated per-function
 * walks; already-computed rows are passed down the recursion so each node's
 * span is read at most once per file.
 *
 * Exported so `control-flow.ts` measures the SAME body node this analyzer
 * counted: a graph built from a different node could not explain the number.
 */
export function findBodyNode(
  root: TSNode,
  startLine: number,
  endLine: number,
  endRow: (n: TSNode) => number,
): TSNode | null {
  let best: TSNode | null = null;
  let bestSpan = -1;

  function walk(n: TSNode, nStart: number, nEnd: number) {
    if (nStart >= startLine && nEnd <= endLine) {
      if (nEnd - nStart > bestSpan) {
        best = n;
        bestSpan = nEnd - nStart;
      }
      // Everything below lies inside the range too, in no more lines, so none can beat (`>`) this node: the whole
      // body of the function is not walked.
      return;
    }

    // Siblings are in source order and never overlap, so their end rows do not decrease and their start rows do not
    // either: the children reaching the range are found by a binary search for the first that ends inside it, and the
    // scan stops at the first that starts past it (a class with hundreds of members is read once per function).
    const kids = n.children;
    let lo = 0;
    let hi = kids.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (endRow(kids[mid]!) + 1 >= startLine) hi = mid;
      else lo = mid + 1;
    }
    for (let i = lo; i < kids.length; i++) {
      const child = kids[i]!;
      const cStart = child.startPosition.row + 1;
      if (cStart > endLine) break;
      walk(child, cStart, endRow(child) + 1);
    }
  }

  walk(root, root.startPosition.row + 1, endRow(root) + 1);
  return best;
}

/** Per-file memo for `endPosition.row`, keyed by tree-sitter's stable node id. */
export function makeEndRowMemo(): (n: TSNode) => number {
  const cache = new Map<number, number>();
  return (n: TSNode) => {
    let v = cache.get(n.id);
    if (v === undefined) {
      v = n.endPosition.row;
      cache.set(n.id, v);
    }
    return v;
  };
}

/**
 * Measure one function: find its body node under `root` by line range, count
 * its branches and nesting, and shape the result as a complexity row.
 *
 * @param functionName - The row's name, `Class.method` for methods
 * @param fn - The declaration, for its line range and parameter count
 * @param root - The file's parse tree
 * @param spec - The language's complexity tables
 * @param endRow - How to read a node's end row (differs per grammar)
 */
function rowFor(
  functionName: string,
  fn: FunctionInfo,
  root: TSNode,
  spec: LanguageComplexitySpec,
  endRow: (n: TSNode) => number,
): ComplexityInfo {
  const body = findBodyNode(root, fn.line, fn.endLine, endRow);
  const m = body ? measureBody(body, fn.line - 1, spec) : { branches: 0, cognitive: 0, nestingDepth: 0 };
  return {
    functionName,
    complexity: 1 + m.branches,
    line: fn.line,
    endLine: fn.endLine,
    cognitive: m.cognitive,
    nestingDepth: m.nestingDepth,
    paramCount: fn.params.length,
  };
}

/**
 * Compute complexity for each function/method in a file: cyclomatic
 * (1 + branches), cognitive, nesting depth and parameter count.
 */
export function computeComplexity(
  tree: TSTree,
  language: Language,
  functions: FunctionInfo[],
  classes: ClassInfo[],
): ComplexityInfo[] {
  // Custom-parsed resource formats (e.g. .dfm) have no code complexity.
  if (pluginFor(language)?.parsing === "custom") return [];

  const spec = complexityFor(language) ?? DEFAULT_COMPLEXITY;
  const results: ComplexityInfo[] = [];
  const root = tree.rootNode;
  const endRow = makeEndRowMemo();

  // Process top-level functions
  for (const fn of functions) {
    // A test suite's body is its tests, each measured on its own. A callback handed on from a function
    // (`<toast.action@17>`, `<ClubCard:onPick@9>`) is measured in the function that writes it.
    if (fn.name === "<setup>" || fn.synthetic || fn.testCase?.kind === "suite" || isHandedOnName(fn.name)) continue;
    results.push(rowFor(fn.name, fn, root, spec, endRow));
  }

  // Process class methods
  for (const cls of classes) {
    for (const method of cls.methods) {
      // A generated member of a real class has no body; an anonymous class's methods (`Runnable$5_23.run`) are its identity.
      if (method.synthetic && !cls.synthetic) continue;
      results.push(rowFor(`${cls.name}.${method.name}`, method, root, spec, endRow));
    }
  }

  return results;
}

/** Aggregate per-file complexity results into FileComplexityInfo */
export function aggregateComplexity(
  perFile: { filePath: string; complexities: ComplexityInfo[] }[],
): FileComplexityInfo[] {
  return perFile
    .filter((f) => f.complexities.length > 0)
    .map((f) => {
      const total = f.complexities.reduce((s, c) => s + c.complexity, 0);
      const max = Math.max(...f.complexities.map((c) => c.complexity));
      const out: FileComplexityInfo = {
        filePath: f.filePath,
        totalComplexity: total,
        maxComplexity: max,
        averageComplexity: Math.round((total / f.complexities.length) * 10) / 10,
        functions: f.complexities,
      };
      // Rows cached by an older extractor carry no cognitive fields — leave
      // the aggregates out rather than reporting a misleading zero.
      if (f.complexities.some((c) => c.cognitive !== undefined)) {
        out.totalCognitive = f.complexities.reduce((s, c) => s + (c.cognitive ?? 0), 0);
        out.maxCognitive = Math.max(...f.complexities.map((c) => c.cognitive ?? 0));
        out.maxNestingDepth = Math.max(...f.complexities.map((c) => c.nestingDepth ?? 0));
      }
      return out;
    });
}
