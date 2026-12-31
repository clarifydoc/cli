import type { FileAnalysis, DuplicateGroup, Language } from "../types/analysis.js";
import { BUILTIN_MEMBERS_BY_LANGUAGE } from "../extractors/registry.js";
import { isTestFile } from "./test-file-detector.js";
import { vendoredMinoritySet } from "./security-scanner.js";

/** A file's `<setup>` (its top-level code and bindings) and a generated member are no function an author copied: neither pass compares them. */
const isSetupOrSynthetic = (fn: { name: string; synthetic?: boolean }): boolean => fn.name === "<setup>" || fn.synthetic === true;

/** Common/idiomatic function names that are expected to repeat across files */
const IDIOMATIC_NAMES = new Set([
  // Lifecycle
  "constructor", "ngOnInit", "ngOnDestroy", "ngOnChanges", "ngAfterViewInit",
  "componentDidMount", "componentWillUnmount", "componentDidUpdate",
  "shouldComponentUpdate", "getDerivedStateFromProps",
  "mounted", "created", "updated", "destroyed", "beforeCreate", "beforeMount",
  "onMount", "onDestroy", "setup",
  // Handlers
  "handleClick", "handleChange", "handleSubmit", "handleInput",
  "onClick", "onChange", "onSubmit", "onBlur", "onFocus",
  // Test
  "setUp", "tearDown", "setUpClass", "tearDownClass",
  "beforeEach", "afterEach", "beforeAll", "afterAll",
  // Python dunders
  "__init__", "__str__", "__repr__", "__eq__", "__hash__", "__len__",
  "__enter__", "__exit__", "__getattr__", "__setattr__", "__iter__", "__next__",
  // Common utilities
  "render", "toString", "toJSON", "clone", "reset", "validate", "init",
  "get", "set", "update", "delete", "create", "find", "fetch", "save",
  "index", "show", "store", "destroy", "edit",
  // Framework entry points
  "main", "configure", "register", "upgrade", "downgrade",
  "<setup>",
]);

/** Calls into code a function needs before its shape is compared. */
const MIN_SHAPE_CALLS = 3;

/** How alike, by `shapeSimilarity`, a structural duplicate must be to the first of its set. */
const STRUCTURAL_SHAPE_MIN = 0.8;

/** Sets of copies looked for among the functions of one outline at most. */
const MAX_SETS = 100;

/** Build a structural fingerprint for a function based on its calls */
function buildFingerprint(
  fn: { calls: { name: string; kind: string }[]; params: { name: string }[]; line: number; endLine: number },
): string {
  const lineCount = Math.floor((fn.endLine - fn.line) / 5) * 5; // bucket by 5
  const callCount = fn.calls.length;
  const paramCount = fn.params.length;
  const crossFileCalls = fn.calls.filter((c) => c.kind === "cross-file").length;
  const dbCalls = fn.calls.filter((c) => c.kind === "database").length;
  const apiCalls = fn.calls.filter((c) => c.kind === "api-call").length;

  return `L${lineCount}C${callCount}P${paramCount}X${crossFileCalls}D${dbCalls}A${apiCalls}`;
}

/** The names a function calls, each once. */
const callNames = (fn: { calls: { name: string }[] }): Set<string> => new Set(fn.calls.map((c) => c.name));

/** How alike two functions are by the names they call (Jaccard). */
function callSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const name of a) if (b.has(name)) shared++;
  return shared / (a.size + b.size - shared);
}

/** The words of an identifier, lower-cased and singular: `fetchOperatorCredits` → fetch, operator, credit. */
function wordsOf(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.toLowerCase().replace(/(?<=..)s$/, ""));
}

/**
 * The shape of a call: its kind and its leaf name without the words of the
 * entity the function is about — the words of the function's own name and of
 * its file's. `updatePost` calling `postService.updatePost(…)` and
 * `updateUser` calling `userService.updateUser(…)` both make a
 * `cross-file:update` call: two copies of one routine written for different
 * entities differ in every name and in nothing else.
 */
function callShape(call: { name: string; kind: string }, entityWords: ReadonlySet<string>): string {
  const leaf = call.name.split(/::|->|[.:#]/).pop() ?? call.name;
  const words = wordsOf(leaf.replace(/^new\s+/, ""));
  // Each entity word reads `*`: `ClubsAPI.getPlayers` in `getPlayers` and
  // `LeaguesAPI.getMatches` in `getMatches` are both `*`.
  const shape = words.map((w) => (entityWords.has(w) ? "*" : w)).join("-").replace(/\*(?:-\*)+/g, "*");
  return `${call.kind}:${shape}`;
}

/** The entity words of a function: those of its name and its file's base name. */
function entityWordsOf(fnName: string, filePath: string): Set<string> {
  const base = filePath.slice(filePath.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  return new Set([...wordsOf(fnName), ...wordsOf(base)]);
}

/** Longest common subsequence of two token lists. */
function lcsLength(a: readonly string[], b: readonly string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      row[j] = a[i - 1] === b[j - 1] ? prev[j - 1]! + 1 : Math.max(prev[j]!, row[j - 1]!);
    }
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * How alike two functions' call sequences are by shape (`callShape`), in
 * order: the longest common subsequence over the longer sequence. Names are
 * not compared, so the measure finds the copy made for another entity and is
 * not fooled by shared incidental calls (`console.log`, `JSON.stringify`)
 * that made unrelated functions look alike by name.
 */
function shapeSimilarity(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return a.length === b.length ? 1 : 0;
  return lcsLength(a, b) / Math.max(a.length, b.length);
}

/**
 * A function's call shapes, in order — only its calls into code (a leaf the
 * language lists as a builtin member, `includes`, `push`, `then`, is
 * evidence of nothing). Null when fewer than three remain: two functions that
 * each call `includes` twice, or two one-line wrappers forwarding to a store
 * (`getStore().save(…)`), share no shape worth reporting.
 */
function shapesOf(fn: { name: string; calls: { name: string; kind: string }[] }, filePath: string, language: Language): string[] | null {
  const builtins = BUILTIN_MEMBERS_BY_LANGUAGE.get(language);
  const entity = entityWordsOf(fn.name, filePath);
  const calls = fn.calls.filter((c) => !builtins?.has(c.name.split(/::|->|[.:#]/).pop() ?? c.name));
  return calls.length >= MIN_SHAPE_CALLS ? calls.map((c) => callShape(c, entity)) : null;
}

/** The held name of an option callback written in place (`<useMutation:mutationFn@4>`, `<ConfirmBox:onConfirm@14>`). */
const OPTION_CALLBACK = /^<[\w$]+:[\w$]+@\d+>$/;

/** A name read without parentheses (`CallInfo.read`) is a value the linker may find runs code, not a call the body makes. */
function withoutReads(a: FileAnalysis): FileAnalysis {
  let changed = false;
  const functions = a.functions.map((fn) => {
    if (!fn.calls.some((c) => c.read || c.syntax)) return fn;
    changed = true;
    return { ...fn, calls: fn.calls.filter((c) => !c.read && !c.syntax) };
  });
  return changed ? { ...a, functions } : a;
}

/**
 * A function stands for the option callbacks it writes in place and hands on (`CallInfo.passed: "argument"` of a held
 * function, named `<useMutation:mutationFn@4>`): their calls are its own, at the place it hands them on. Two hooks
 * built the same way are as alike as when the callback's body was theirs.
 */
function withHeldCalls(a: FileAnalysis): FileAnalysis {
  const held = new Map<string, FileAnalysis["functions"][0]["calls"]>();
  for (const fn of a.functions) if (OPTION_CALLBACK.test(fn.name)) held.set(fn.name, fn.calls);
  if (held.size === 0) return a;
  const inlined = (calls: FileAnalysis["functions"][0]["calls"], depth: number): FileAnalysis["functions"][0]["calls"] =>
    calls.flatMap((c) => (c.passed === "argument" && depth < 3 && held.has(c.name) ? inlined(held.get(c.name)!, depth + 1) : [c]));
  return { ...a, functions: a.functions.map((fn) => (fn.calls.some((c) => c.passed === "argument" && held.has(c.name)) ? { ...fn, calls: inlined(fn.calls, 0) } : fn)) };
}

/** A function of an outline, with what it is compared by. */
interface Outlined {
  filePath: string;
  name: string;
  line: number;
  /** `shapesOf` it, and how often each shape is there. */
  shape: string[] | null;
  shapes: ReadonlyMap<string, number>;
  names: ReadonlySet<string>;
}

/**
 * How alike two functions of one outline are, 0 when neither measure says they are copies: the same calls in the same
 * order by shape (the copy written for another entity), or the same calls by name. The order is looked at only where
 * enough shapes are shared at all, which is cheap to see.
 */
function likeness(a: Outlined, b: Outlined): number {
  let byShape = 0;
  if (a.shape && b.shape) {
    let shared = 0;
    for (const [shape, times] of a.shapes) shared += Math.min(times, b.shapes.get(shape) ?? 0);
    if (shared / Math.max(a.shape.length, b.shape.length) >= STRUCTURAL_SHAPE_MIN) byShape = shapeSimilarity(a.shape, b.shape);
  }
  const byName = callSimilarity(a.names, b.names);
  return Math.max(byShape >= STRUCTURAL_SHAPE_MIN ? byShape : 0, byName > 0.7 ? byName : 0);
}

/**
 * The sets of real copies among the functions of one outline, which alone is not the same code. Each function is
 * compared with the first one of every set, so a function that is like none hides no copies that come behind it. Once
 * there are `MAX_SETS` sets, a function that is like none of them is left out: a large group stays cheap.
 */
function copiesAmong(fns: readonly Outlined[]): { fn: Outlined; similarity: number }[][] {
  const sets: { fn: Outlined; similarity: number }[][] = [];
  for (const fn of fns) {
    let similarity = 0;
    const set = sets.find(([first]) => (similarity = likeness(first!.fn, fn)) > 0);
    if (set) set.push({ fn, similarity });
    else if (sets.length < MAX_SETS) sets.push([{ fn, similarity: 1 }]);
  }
  return sets.filter((set) => set.length > 1);
}

/**
 * Detect duplicate functions across files.
 */
export function detectDuplicates(analyses: FileAnalysis[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];

  // Test files are full of intentionally repeated scaffolding (mock factories,
  // mount helpers) — not duplication the team should deduplicate. Minified or
  // bundled artifacts are excluded too: a webpack bundle carries compiled
  // COPIES of authored functions, so every source function would pair with
  // its own build output.
  const vendored = vendoredMinoritySet(analyses);
  const authored = analyses
    .filter((a) => !a.minified && !vendored.has(a.filePath) && !isTestFile(a.filePath, a.language))
    .map(withoutReads)
    .map(withHeldCalls);

  // ── Name-based duplication ──
  const fnByName = new Map<string, { filePath: string; line: number; fn: FileAnalysis["functions"][0] }[]>();

  for (const a of authored) {
    for (const fn of a.functions) {
      if (isSetupOrSynthetic(fn)) continue;
      if (IDIOMATIC_NAMES.has(fn.name)) continue;
      if (fn.name.length < 3) continue;
      if (fn.name.startsWith("_") && fn.name.endsWith("_")) continue;
      // Skip decorated functions (framework handlers)
      if (fn.decorators.length > 0) continue;
      // A shared name only signals copy-paste when there's a body worth
      // comparing — tiny handlers (submit/logout/onDragStart) repeat by idiom.
      if (fn.endLine - fn.line < 5) continue;
      if (fn.calls.length < 2) continue;

      const existing = fnByName.get(fn.name) ?? [];
      existing.push({ filePath: a.filePath, line: fn.line, fn });
      fnByName.set(fn.name, existing);
    }
  }

  for (const [name, occurrences] of fnByName) {
    // Same name is not duplication — require each occurrence to actually make
    // the same calls as the first before it counts toward the group.
    const anchor = callNames(occurrences[0]!.fn);
    const similar = occurrences
      .map((o) => ({ ...o, similarity: callSimilarity(anchor, callNames(o.fn)) }))
      .filter((o) => o.similarity >= 0.6);

    const uniqueFiles = new Set(similar.map((o) => o.filePath));
    if (uniqueFiles.size < 3) continue;

    groups.push({
      functionName: name,
      occurrences: similar.map((o) => ({
        filePath: o.filePath,
        line: o.line,
        similarity: Math.round(o.similarity * 100),
      })),
      kind: "name-based",
    });
  }

  // ── Structural fingerprint duplication ──
  const foundByName = new Set(groups.map((g) => g.functionName));
  const fingerprints = new Map<string, Outlined[]>();

  for (const a of authored) {
    for (const fn of a.functions) {
      if (isSetupOrSynthetic(fn)) continue;
      if (fn.endLine - fn.line < 5) continue; // skip very short functions
      if (fn.calls.length < 2) continue; // need some structure to compare

      const fp = buildFingerprint(fn);
      const existing = fingerprints.get(fp) ?? [];
      const shape = shapesOf(fn, a.filePath, a.language);
      const shapes = new Map<string, number>();
      for (const s of shape ?? []) shapes.set(s, (shapes.get(s) ?? 0) + 1);
      existing.push({ filePath: a.filePath, name: fn.name, line: fn.line, shape, shapes, names: callNames(fn) });
      fingerprints.set(fp, existing);
    }
  }

  for (const fns of fingerprints.values()) {
    for (const similar of copiesAmong(fns)) {
      const uniqueFiles = new Set(similar.map(({ fn }) => fn.filePath));
      if (uniqueFiles.size < 2) continue;

      // What is found by its name already is not said twice.
      const names = new Set(similar.map(({ fn }) => fn.name));
      if (names.size === 1 && foundByName.has(similar[0]!.fn.name)) continue;

      groups.push({
        functionName: [...names].join(", "),
        occurrences: similar.map(({ fn, similarity }) => ({
          filePath: fn.filePath,
          line: fn.line,
          similarity: Math.round(similarity * 100),
        })),
        kind: "structural",
      });
    }
  }

  return groups;
}
