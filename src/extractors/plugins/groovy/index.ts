import type { ClassInfo, FunctionInfo, ParamInfo, PropertyInfo } from "../../../types/analysis.js";
import { extractClassesWithSpec, findEndLine, splitBracketedArgs, textAfterLine, type CallPattern, type FollowingText, type RegexLangSpec } from "../shared/regex-base.js";
import { extractGroovyRoutes } from "./routes.js";
import { extractGroovyDataSources } from "./data-sources.js";
import { markSpockTests } from "./spock.js";
import { stateLibraryReceivers } from "./declared-receiver.js";
import { GROOVY_CONSTRUCTION, GROOVY_PACKAGE_PATH_CALL, constructedChain, constructedClass } from "./construction-args.js";

/**
 * Groovy regex spec (Grails, Spock, Gradle-free Groovy, Jenkins pipelines).
 * The grammar on npm (tree-sitter-groovy 0.1.2) left 56% of Spock's source in
 * ERROR nodes, so Groovy takes the regex path.
 *
 * A Groovy declaration is told from a call by what precedes the name: `def`,
 * a modifier, or a type (`String`, `java.util.List<X>`, a primitive). A call
 * — `transaction(true) { … }`, `println foo(x)` — has none of those.
 */

const MODIFIER = String.raw`(?:public|private|protected|static|final|abstract|synchronized|native|default)`;
/** Leading annotations of a declaration line: `@Transactional`, `@GetMapping("/x")`. */
const ANNOTATIONS = String.raw`(?:@[\w.]+(?:\([^)]*\))?\s+)*`;
/**
 * A declared type: Capitalized (optionally package-qualified, generic, array)
 * or a primitive. A lowercase word is never a type here — `println foo(x)`.
 */
const TYPE = String.raw`(?:(?:[a-z_]\w*\.)*[A-Z]\w*(?:\s*<[^()=]*?>)?|void|boolean|byte|char|short|int|long|float|double)(?:\[\])*`;

const DEF_METHOD = new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*def\s+(?:<[^>]+>\s+)?([A-Za-z_]\w*)\s*\(`);
const TYPED_METHOD = new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*(?:<[^>]+>\s+)?${TYPE}\s+([A-Za-z_]\w*)\s*\(`);
/** Spock feature method: `def "adds two numbers"() {`, or `void 'adds two numbers'() {`. */
const SPOCK_FEATURE = new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*(?:def|void)\s+["']([^"']+)["']\s*\(`);
/** A closure-valued field: Grails 1.x/2.x controller actions (`def list = { … }`). */
const CLOSURE_MEMBER = new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*def\s+([a-z_]\w*)\s*=\s*\{`);

/** Return type written before the name (`def` declares none). */
function parseGroovyReturnType(line: string): string | null {
  const m = line.match(new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*(?:<[^>]+>\s+)?(${TYPE})\s+[A-Za-z_]\w*\s*\(`));
  return m ? m[1]!.replace(/\s+/g, "") : null;
}

/** Where a method's own type-parameter list opens: `static <T> T fetch(…)`, after its annotations and modifiers. */
const TYPE_PARAMETERS_AT = new RegExp(String.raw`^\s*${ANNOTATIONS}(?:${MODIFIER}\s+)*<`);

/**
 * The names a method's own type-parameter list binds (`static <K, V extends Club> V pick(K key)` → `["K", "V"]`):
 * placeholders the call binds, no class of that name. Undefined for a method without one.
 */
function groovyTypeParameterNames(line: string): string[] | undefined {
  const open = TYPE_PARAMETERS_AT.exec(line);
  if (!open) return undefined;
  let depth = 1;
  let i = open[0].length;
  for (; i < line.length && depth > 0; i++) {
    if (line[i] === "<") depth++;
    else if (line[i] === ">") depth--;
  }
  if (depth > 0) return undefined;
  const names = splitBracketedArgs(line.slice(open[0].length, i - 1))
    .map((part) => /^\s*([A-Za-z_]\w*)/.exec(part)?.[1])
    .filter((name): name is string => !!name);
  return names.length > 0 ? names : undefined;
}

/** Records each function's own type parameters (`FunctionInfo.typeParameterNames`) from its declaration line. */
function markTypeParameters(lines: readonly string[], fns: readonly FunctionInfo[]): void {
  for (const fn of fns) {
    const names = groovyTypeParameterNames(lines[fn.line - 1] ?? "");
    if (names) fn.typeParameterNames = names;
  }
}

/** `@PathVariable Long id`, `String name = "x"`, `def x`, `final Map params`, `String... args`, `x`. */
function parseGroovyParam(raw: string): ParamInfo | null {
  let text = raw.trim().replace(/^(?:@[\w.]+(?:\([^)]*\))?\s+)*/, "");
  if (!text) return null;
  let defaultValue: string | null = null;
  const eq = text.search(/=(?!=)/);
  if (eq >= 0) {
    defaultValue = text.slice(eq + 1).trim() || null;
    text = text.slice(0, eq).trim();
  }
  const m = text.match(/^(?:final\s+)?(?:(.+?)\s+)?(?:\.\.\.\s*)?([A-Za-z_]\w*)$/);
  if (!m) return null;
  const type = m[1] && m[1] !== "def" ? m[1].replace(/\.\.\.$/, "[]").replace(/\s+/g, "") : null;
  return { name: m[2]!, type, defaultValue };
}

/** Field declarations at class-body depth: `String title`, `static hasMany = [...]`, `def bookService`. */
const FIELD = new RegExp(
  String.raw`^\s*((?:@[\w.]+(?:\([^)]*\))?\s+)*)((?:(?:public|private|protected|static|final|transient|volatile)\s+)*)(def|${TYPE})\s+([a-zA-Z_]\w*)\s*(?:=\s*(.*?))?\s*;?\s*$`,
);

function buildField(m: RegExpMatchArray): PropertyInfo | null {
  const mods = m[2]!;
  const rawType = m[3]!;
  const name = m[4]!;
  // `def x = { … }` is a closure member — a function, not state.
  if (/^\{/.test(m[5] ?? "")) return null;
  const prop: PropertyInfo = {
    name,
    // An untyped property takes the class its initializer constructs (`def made = new Club()`).
    type: rawType === "def" ? constructedClass(m[5] ?? "") : rawType.replace(/\s+/g, ""),
    visibility: /\bprivate\b/.test(mods) ? "private" : /\bprotected\b/.test(mods) ? "protected" : "public",
    isStatic: /\bstatic\b/.test(mods),
    isReadonly: /\bfinal\b/.test(mods),
  };
  const decorators = [...m[1]!.matchAll(/@([\w.]+(?:\([^)]*\))?)/g)].map((d) => d[1]!.replace(/\s+/g, " "));
  if (decorators.length > 0) prop.decorators = decorators;
  return prop;
}

/** `extends Base` / `implements A, B<T>` from a declaration header, each as written with its package, without type arguments. */
function heritage(header: string): { base: string | null; interfaces: string[] } {
  const base = header.match(/\bextends\s+([\w.]+)/)?.[1] ?? null;
  const impl = header.match(/\bimplements\s+(.+?)\s*(?:\{|$)/)?.[1];
  const interfaces = impl ? splitBracketedArgs(impl).map((s) => s.trim().replace(/<.*$/, "")).filter(Boolean) : [];
  return { base, interfaces };
}

/**
 * Words that open a statement which is not a command call — see
 * GROOVY_COMMAND_CALL.
 */
const STATEMENT_KEYWORDS = [
  "def", "var", "return", "throw", "new", "assert", "import", "package", "if", "else", "for", "while", "do",
  "switch", "case", "default", "break", "continue", "try", "catch", "finally", "in", "instanceof", "as",
  "class", "interface", "trait", "enum", "record", "extends", "implements", "static", "final", "public",
  "private", "protected", "abstract", "synchronized", "transient", "volatile", "native", "goto", "const",
  "this", "super", "null", "true", "false", "void", "boolean", "byte", "char", "short", "int", "long", "float",
  "double", "it", "yield",
];

/**
 * A command expression — a call written without parentheses, which is how
 * Grails and Jenkins code is written: `render view: "list"`, `redirect
 * action: "show"`, `respond book`, `log.info "x"`, `sh "make"`, and the
 * closure-taking DSL calls `pipeline { … }` / `list.each { … }`. The name is
 * lowercase (a Capitalized one declares a typed variable: `String name`),
 * no keyword, and an argument follows — a bare name on its own line is a
 * value (a closure's implicit return), not a call. It may be the value a
 * local is declared with (`def data = load 'x.json'`), and a statement also
 * starts after `{`, `;` and a closure's `->` (`{ b -> importBook b }`).
 */
const GROOVY_COMMAND_CALL: CallPattern = {
  pattern: new RegExp(
    String.raw`(?:^|[{;]|->)\s*(?:(?:def|final|var|${TYPE})\s+[a-zA-Z_]\w*\s*=\s*)?` +
      String.raw`(?!(?:${STATEMENT_KEYWORDS.join("|")})\b(?!\.))([a-z_]\w*(?:\.[a-zA-Z_]\w*)*)` +
      String.raw`[ \t]+(?!(?:in|as|instanceof)\b)(?=[\w"'\[$\{])`,
  ),
  notAfter: /(?:[,(\[+\-*/=?]|&&|\|\|)\s*$/,
  buildName: (m) => {
    const name = m[1]!;
    return { name, leafName: name.slice(name.lastIndexOf(".") + 1) };
  },
};

/** The class path of a construction, before a `<…>` type argument list that precedes its `(`. */
const DIAMOND = /^(new\s+(?:[A-Za-z_]\w*\.)*[A-Z]\w*)\s*<[^()]*?>(?=\s*\()/;
const SINGLE_INSTANCE_CALL = /^([A-Z]\w*)\.(\w+)\s*\(/;
/** GORM lookups that return ONE instance of the class they are called on. */
const SINGLE_INSTANCE_LOOKUP = /^(?:get|read|load|lock|first|last|findBy\w+|findOrCreateBy\w+|findOrSaveBy\w+|findWhere)$/;

/** The class of `Book.get(id)` / `Book.findByTitle(t)` (a GORM lookup of one instance), else null. */
function singleInstanceLookup(init: string): string | null {
  const m = SINGLE_INSTANCE_CALL.exec(init);
  return m && SINGLE_INSTANCE_LOOKUP.test(m[2]!) ? m[1]! : null;
}

/**
 * Locals whose class the body states: `def book = new Book(params)`,
 * `Book book = …`, `def book = Book.get(id)` / `Book.findByTitle(t)`. What
 * lets the linker type `book.save()` — a GORM method no class declares — and
 * veto a same-named method elsewhere.
 */
function extractGroovyLocalTypes(bodyLines: string[]): NonNullable<FunctionInfo["localTypes"]> {
  const out: NonNullable<FunctionInfo["localTypes"]> = [];
  const seen = new Set<string>();
  const add = (name: string, type: string) => {
    if (!seen.has(name)) { seen.add(name); out.push({ name, type }); }
  };
  for (const [i, line] of bodyLines.entries()) {
    const inferred = line.match(/^\s*(?:def|final|var)\s+([a-z_]\w*)\s*=\s*(.*)$/);
    if (inferred) {
      const init = inferred[2]!;
      const following: FollowingText = (max) => textAfterLine(bodyLines, i, max);
      // `new Club(…)` types the local only when the construction is the whole initializer (`new ClubBuilder().build()` is
      // whatever `build` returns); a diamond (`new Club<>(…)`) is the class too. Arguments and a chain that go on past the
      // line are read with it. A path through a package or an outer class
      // (`new ImmutableList.Builder()`) types nothing: its last segment alone is no class the project declares.
      const type = /^new\s+[A-Z]\w*\s*[(<]/.test(init)
        ? constructedClass(init.replace(DIAMOND, "$1"), following)
        : singleInstanceLookup(init);
      if (type) add(inferred[1]!, type);
      else if (/^new\s/.test(init)) {
        // A member chain off a construction (`new Pitch(p).absoluteFile`): typed by the declared member the chain ends on.
        const from = constructedChain(init.replace(DIAMOND, "$1"), following);
        if (from && !seen.has(inferred[1]!)) { seen.add(inferred[1]!); out.push({ name: inferred[1]!, type: "", from }); }
      }
      continue;
    }
    const declared = line.match(new RegExp(String.raw`^\s*(?:final\s+)?(${TYPE})\s+([a-z_]\w*)\s*=`));
    if (declared) add(declared[2]!, declared[1]!.replace(/\s+/g, "").replace(/<.*$/, ""));
  }
  return out;
}

/**
 * Whether the baseline's `name(` at offset `at` of `line` is the name a method declaration line declares (`void kick(int n) {`
 * inside a feature's anonymous class): a declaration is no call of itself.
 */
function declaresNameAt(line: string, at: number): boolean {
  for (const re of [DEF_METHOD, TYPED_METHOD]) {
    const m = re.exec(line);
    if (!m) continue;
    const open = m.index + m[0].length - 1;
    if (line.lastIndexOf(m[1]!, open) === at) return true;
  }
  return false;
}

/** 1-based [start, end] of every method / closure-member declaration in the file. */
const SPANS = new WeakMap<string[], Array<[number, number]>>();
function memberSpans(lines: string[]): Array<[number, number]> {
  let spans = SPANS.get(lines);
  if (!spans) {
    spans = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      if (/^\s*\/\//.test(line)) continue;
      if (SPOCK_FEATURE.test(line) || DEF_METHOD.test(line) || TYPED_METHOD.test(line) || CLOSURE_MEMBER.test(line)) {
        spans.push([i + 1, findEndLine(lines, i, "brace")]);
      }
    }
    SPANS.set(lines, spans);
  }
  return spans;
}

/**
 * Closure members declared INSIDE another member (a local `def fmt = { … }`
 * in a method) are locals, not functions of the file. The generic extractors
 * match them at any depth; keep only those no other declaration encloses.
 */
function dropNestedClosures(lines: string[], fns: FunctionInfo[]): FunctionInfo[] {
  const spans = memberSpans(lines);
  return fns.filter((fn) => {
    if (!CLOSURE_MEMBER.test(lines[fn.line - 1] ?? "")) return true;
    return !spans.some(([start, end]) => start < fn.line && end >= fn.endLine);
  });
}

export const groovySpec: RegexLangSpec = {
  language: "groovy",
  extensions: [".groovy", ".gvy", ".gy", ".gsh"],
  indentBased: false,
  lineCommentPrefixes: ["//"],
  // A script (no class) runs its statements; a Jenkinsfile is one.
  topLevelCalls: true,

  functionPatterns: [
    { pattern: SPOCK_FEATURE, isExported: () => true },
    { pattern: DEF_METHOD, isExported: (line) => !/\bprivate\b/.test(line) },
    { pattern: TYPED_METHOD, isExported: (line) => !/\bprivate\b/.test(line) },
    { pattern: CLOSURE_MEMBER, isExported: (line) => !/\bprivate\b/.test(line) },
  ],

  classPatterns: [
    {
      pattern: /^\s*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|abstract|final|static|sealed|non-sealed)\s+)*(?:class|enum|record)\s+([A-Z]\w*)/,
      getExtends: (line) => heritage(line).base,
      getImplements: (line) => heritage(line).interfaces,
    },
    {
      // A trait carries behaviour, but it is what a class implements: the
      // linker's interface.
      pattern: /^\s*(?:@[\w.]+(?:\([^)]*\))?\s+)*(?:(?:public|private|protected|abstract|static)\s+)*(?:interface|trait|@interface)\s+([A-Z]\w*)/,
      kind: "interface",
      getExtends: (line) => heritage(line).base,
      getImplements: (line) => heritage(line).interfaces,
    },
  ],

  propertyPatterns: [{ pattern: FIELD, build: buildField }],
  parseParam: parseGroovyParam,
  parseReturnType: parseGroovyReturnType,
  /** `@Transactional` / `@GetMapping("/x")` on the line above a declaration. */
  attributeLine: { pattern: /^\s*@([\w.]+(?:\([^)]*\))?)\s*$/ },
  callPatterns: [
    GROOVY_COMMAND_CALL,
    GROOVY_PACKAGE_PATH_CALL,
    { ...GROOVY_CONSTRUCTION, claimsLeafAt: (line, at) => GROOVY_CONSTRUCTION.claimsLeafAt!(line, at) || declaresNameAt(line, at) },
  ],
  extractLocalTypes: (bodyLines) => extractGroovyLocalTypes(bodyLines),

  // `package league.clubs` (a Groovy script may lack one).
  extractPackageName: (lines) => {
    for (const line of lines) {
      const m = /^\s*package\s+([\w.]+)\s*;?\s*(?:\/\/.*)?$/.exec(line);
      if (m) return m[1]!;
      if (/^\s*(?:import|class|interface|trait|enum|def|@)/.test(line)) break;
    }
    return null;
  },

  importPatterns: [
    {
      // import a.b.C / import a.b.C as D / import static a.b.C.m / import a.b.*
      pattern: /^\s*import\s+(?:static\s+)?([\w.]+?)(?:\.\*)?(?:\s+as\s+(\w+))?\s*;?\s*$/,
      getSource: (m) => m[1],
      getSpecifiers: (m) => {
        if (m[2]) return [m[2]];
        if (/\.\*\s*;?\s*$/.test(m[0])) return [];
        return [m[1].split(".").pop()!];
      },
      isGlob: (m) => /\.\*\s*;?\s*$/.test(m[0]),
    },
  ],

  extractClasses: (lines: string[], _fns: FunctionInfo[]): ClassInfo[] => {
    const classes = extractClassesWithSpec(lines, groovySpec);
    for (const cls of classes) {
      // `class Book implements Serializable,` / `  Comparable<Book> {` — read the whole header.
      let header = lines[cls.line - 1] ?? "";
      for (let i = cls.line; i < Math.min(cls.endLine, lines.length) && !header.includes("{"); i++) header += " " + lines[i];
      const { base, interfaces } = heritage(header);
      cls.extends = base;
      cls.implements = interfaces;
      cls.methods = dropNestedClosures(lines, cls.methods);
      markTypeParameters(lines, cls.methods);
      stateLibraryReceivers(lines, cls.methods);
    }
    return classes;
  },
  postProcessFunctions: (lines, fns) => {
    const kept = dropNestedClosures(lines, fns);
    markTypeParameters(lines, kept);
    stateLibraryReceivers(lines, kept);
    return kept;
  },
  postProcessClasses: (lines, classes, filePath) => {
    markSpockTests(lines, classes, filePath ?? "");
    return classes;
  },

  extractRoutes: (lines, classes, filePath) => extractGroovyRoutes(lines, classes, filePath ?? ""),
  extractDataSources: extractGroovyDataSources,
};
