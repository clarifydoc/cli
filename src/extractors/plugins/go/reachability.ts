import type { ExportInfo, FileAnalysis, ImportInfo } from "../../../types/analysis.js";
import { extractGoImports } from "./imports.js";
import { conventionReachability, withPassive } from "../shared/reachability-kit.js";

/**
 * Go dead-code model. The unit is the PACKAGE (a directory): its files compile
 * together, so reaching one reaches all. An import path names a package —
 * the go.mod `module` path plus the directory — so resolution is exact; a
 * package no `main` package imports, directly or not, is dead. A library
 * module (no `main` anywhere) has nothing to walk from and is not judged.
 *
 * Exports are judged per package (`declaredExports`, `exportUses`): a capitalized function or type is used when
 * a file of its own package names it bare, or another package names it `alias.Name` through an import of the
 * package. A method, `init`, `Test*`/`Benchmark*`/`Example*`/`Fuzz*`, a name a `//export` or `//go:linkname`
 * comment names, anything in a `main` package, a generated file and a package that imports `reflect` or
 * `plugin` are never judged.
 */
export const goReachability = conventionReachability({
  extensions: [".go"],
  unit: "directory",
  mainFunctions: /^main$/,
  passiveFiles: [
    [/(?:^|\/)(?:magefile|tools)\.go$/, "build tooling"],
    [/(?:^|\/)(?:hack|scripts?)\//, "build scripts"],
  ],
  async extend(_ctx, kit, base) {
    // go.mod per module root: `module example.com/app`.
    const modules: Array<{ root: string; path: string }> = [];
    for (const root of kit.roots) {
      const text = await kit.readText(root ? `${root}/go.mod` : "go.mod");
      const m = text && /^[^\S\r\n\u2028\u2029]*module\s+(\S+)/m.exec(text);
      if (m) modules.push({ root, path: m[1]! });
    }
    const byDir = new Map<string, string[]>();
    const packageNames = new Map<string, string>();
    for (const f of kit.files) {
      if (f.endsWith("_test.go")) continue;
      const dir = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "";
      const list = byDir.get(dir);
      if (list) list.push(f);
      else byDir.set(dir, [f]);
    }
    // The name a package declares can differ from its directory (`v2`, `go-x`): `import "…/x"` binds that name.
    for (const [dir, list] of byDir) {
      const head = await kit.readText(list[0]!);
      const m = head && PACKAGE_CLAUSE.exec(head);
      if (m) packageNames.set(dir, m[1]!);
    }
    const dirOfImport = (fromFile: string, source: string): string | undefined => {
      for (const mod of modules) {
        if (source !== mod.path && !source.startsWith(mod.path + "/")) continue;
        return [mod.root, source.slice(mod.path.length).replace(/^\//, "")].filter(Boolean).join("/");
      }
      return undefined;
    };
    // A module whose root package is not `main` is (also) a library: any
    // package outside internal/ and cmd/ may be imported by other modules.
    const appModules = new Set(modules.filter((m) => kit.files.includes(m.root ? `${m.root}/main.go` : "main.go")).map((m) => m.root));
    const usesOf = (imports: readonly ImportInfo[], source: string | undefined) => {
      const names = new Set<string>();
      const qualified: Array<{ source: string; name: string }> = [];
      if (!source) return { names: [] as string[], qualified };
      // A swag annotation names the types a route returns (`// @Success 200 {object} club.Standing`): a use.
      const annotations = source.split("\n").filter((l) => TOOL_ANNOTATION.test(l.trimStart())).join("\n");
      const code = stripDeclarations(stripComments(source)) + "\n" + annotations;
      const byAlias = new Map<string, string[]>();
      for (const imp of imports) {
        if (imp.executes) continue;
        if (imp.inScope) {
          qualified.push({ source: imp.source, name: "*" });
          continue;
        }
        if (imp.specifiers.length === 0) continue;
        const dir = dirOfImport("", imp.source);
        const declared = dir === undefined ? undefined : packageNames.get(dir);
        for (const alias of new Set([imp.specifiers[0]!, ...(declared ? [declared] : [])])) {
          const list = byAlias.get(alias);
          if (list) list.push(imp.source);
          else byAlias.set(alias, [imp.source]);
        }
      }
      for (const m of code.matchAll(QUALIFIED_OR_BARE)) {
        if (m[2] !== undefined) {
          for (const src of byAlias.get(m[1]!) ?? []) qualified.push({ source: src, name: m[2] });
        } else if (m[3] !== undefined) names.add(m[3]);
      }
      return { names: [...names], qualified };
    };
    // Generated Go files discovery left out (an interpreter's symbol table): read here, so what they name stays used.
    const dirOfFile = (f: string): string => (f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "");
    const unseen = new Map<string, Array<ReturnType<typeof usesOf>>>();
    const unseenOrphans: Array<ReturnType<typeof usesOf>> = [];
    let capHit = false;
    {
      const analyzed = new Set(kit.files);
      let read = 0;
      let probed = 0;
      for (const f of [...(await kit.listFiles())].sort()) {
        if (!f.endsWith(".go") || analyzed.has(f)) continue;
        // Only a file whose header marks it generated is read whole and counts toward the cap: an ignored tree of
        // hand-written code leaves the judgment as it is.
        // A tree of tens of thousands of ignored files must not cost one open each: past the probe cap nothing is judged.
        if (++probed > HEAD_PROBE_LIMIT) {
          capHit = true;
          break;
        }
        const head = await kit.readHead(f, GENERATED_HEAD);
        if (!head || !GENERATED.test(head)) continue;
        if (read >= UNSEEN_LIMIT) {
          capHit = true;
          break;
        }
        const text = await kit.readText(f);
        read++;
        if (!text) continue;
        const uses = usesOf(extractGoImports(text.split("\n")), text);
        const dir = dirOfFile(f);
        if (byDir.has(dir)) (unseen.get(dir) ?? unseen.set(dir, []).get(dir)!).push(uses);
        else unseenOrphans.push(uses);
      }
    }
    return {
      // Past the read cap some generated files stay unread: their uses are unknown, so no export is judged.
      judgeExports: !capHit,
      declaredExports: (analysis, source, unit) => declaredGoExports(analysis, source, unit),
      // A package of an application module outside `internal/` and `cmd/` may be imported by other modules.
      importableExports: (analysis) => appModules.has(kit.rootOf(analysis.filePath)) && !INTERNAL_OR_CMD.test(analysis.filePath),
      exportUses(analysis, source) {
        const own = usesOf(analysis.imports, source);
        // A generated file discovery skipped (an interpreter's symbol table) still names what it wraps:
        // its uses ride on the first file of its package, or on the first file overall when it has none.
        const rides = (analysis.filePath === (byDir.get(dirOfFile(analysis.filePath))?.[0] ?? kit.files[0]) ? unseen.get(dirOfFile(analysis.filePath)) : undefined) ?? [];
        const lost = analysis.filePath === kit.files[0] ? unseenOrphans : [];
        let names = own.names;
        let qualified = own.qualified;
        for (const u of [...rides, ...lost]) {
          names = names.concat(u.names);
          qualified = qualified.concat(u.qualified);
        }
        return { names, qualified };
      },
      ...withPassive(base, (analysis, relPath) => {
        const mod = modules.find((m) => m.root === kit.rootOf(analysis.filePath));
        if (!mod || appModules.has(mod.root)) return null;
        return /(?:^|\/)(?:internal|cmd)\//.test(relPath) || analysis.functions.some((f) => f.name === "main")
          ? null
          : "importable package of a library module (public API)";
      }),
      resolve(_fromFile: string, source: string): string[] {
        for (const mod of modules) {
          if (source !== mod.path && !source.startsWith(mod.path + "/")) continue;
          const rest = source.slice(mod.path.length).replace(/^\//, "");
          const dir = [mod.root, rest].filter(Boolean).join("/");
          return [...(byDir.get(dir) ?? [])];
        }
        return [];
      },
    };
  },
});

/** `package club` — the first clause of a file (comments before it are skipped by the search). */
const PACKAGE_CLAUSE = /^package[^\S\r\n]+([A-Za-z_]\w*)/m;
/** `alias.Name` (groups 1, 2) or a bare capitalized name not after a word or a selector (group 3); a variadic `...Name` is bare. */
const QUALIFIED_OR_BARE = /(?<!\w)(?<!\w\.)(?:([A-Za-z_]\w*)\.([A-Z]\w*)|([A-Z]\w*))/g;
/** Generated Go files read that discovery skipped, at most (a skipped file is rare: an interpreter's symbol table). */
const UNSEEN_LIMIT = 400;
/** Most unanalyzed `.go` files whose first bytes are read to tell a generated one. */
const HEAD_PROBE_LIMIT = UNSEEN_LIMIT * 20;
/** How much of a file the generated-code header is looked for in. */
const GENERATED_HEAD = 400;
const INTERNAL_OR_CMD = /(?:^|\/)(?:internal|cmd)\//;
const GENERATED = /^\/\/ Code generated .*DO NOT EDIT\.?$/m;
const TOOL_ANNOTATION = /^\/\/[^\S\r\n]*(?:@[A-Za-z]+|swagger:)/;
const NOLINT_UNUSED = /\/\/[^\S\r\n]*nolint:[\w,]*(?:unused|deadcode)/;
const TEST_NAME = /^(?:Test|Benchmark|Example|Fuzz)/;
const TYPE_LINE = /^type[^\S\r\n]+([A-Z]\w*)(.*)$/;
const TYPE_BLOCK_ENTRY = /^(?: |\t)([A-Z]\w*)[^\S\r\n]+(.*)$/;

function typeKind(rest: string): ExportInfo["kind"] {
  const t = rest.replace(/^\[.*?\]\s*/, "").replace(/^=\s*/, "");
  return t.startsWith("interface") ? "interface" : t.startsWith("struct") ? "class" : "type";
}

/** The capitalized functions and types a Go file declares that could be judged unused (see {@link goReachability}). */
function declaredGoExports(
  analysis: FileAnalysis,
  source: string | undefined,
  unit: readonly FileAnalysis[],
): Array<{ name: string; kind: ExportInfo["kind"]; line: number }> {
  if (!source || analysis.packageClause === "main" || GENERATED.test(source)) return [];
  for (const u of unit) if (u.imports.some((i) => i.source === "reflect" || i.source === "plugin")) return [];
  const out: Array<{ name: string; kind: ExportInfo["kind"]; line: number }> = [];
  const named = new Set<string>();
  for (const raw of source.split("\n")) {
    const comment = /^\/\/(?:export[^\S\r\n]+(\w+)|go:linkname[^\S\r\n]+(\w+))/.exec(raw.trimStart());
    if (comment) named.add(comment[1] ?? comment[2]!);
  }
  const lines = stripComments(source).split("\n");
  let inTypeBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.replace(/\r$/, "");
    if (inTypeBlock) {
      if (line.startsWith(")")) inTypeBlock = false;
      else {
        const m = TYPE_BLOCK_ENTRY.exec(line);
        if (m) out.push({ name: m[1]!, kind: typeKind(m[2]!), line: i + 1 });
      }
      continue;
    }
    if (/^type[^\S\r\n]*\(/.test(line)) {
      inTypeBlock = true;
      continue;
    }
    const t = TYPE_LINE.exec(line);
    if (t) out.push({ name: t[1]!, kind: typeKind(t[2]!.trimStart()), line: i + 1 });
  }
  for (const f of analysis.functions) {
    if (f.name === "<setup>" || !/^[A-Z]\w*$/.test(f.name)) continue;
    out.push({ name: f.name, kind: "function", line: f.line });
  }
  const rawLines = source.split("\n");
  /** Documentation a generator reads (a swag `@Router`, go-swagger `swagger:`) or a lint pragma saying "unused on purpose". */
  const documentedForTools = (line: number): boolean => {
    if (NOLINT_UNUSED.test(rawLines[line - 1] ?? "")) return true;
    for (let i = line - 2; i >= 0; i--) {
      const text = rawLines[i]!.trimStart();
      if (!text.startsWith("//")) break;
      if (TOOL_ANNOTATION.test(text)) return true;
    }
    return false;
  };
  return out.filter((e) => !named.has(e.name) && !TEST_NAME.test(e.name) && !documentedForTools(e.line));
}

/**
 * The source with its comments blanked (newlines kept, so lines stay where they were). A `//` or `/*` inside a
 * string or rune literal is not a comment; string contents stay, since a name in one only keeps code alive.
 */
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  const n = source.length;
  while (i < n) {
    const c = source[i]!;
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      i += 2;
      while (i < n && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      out += " ";
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && source[j] !== c && source[j] !== "\n") j += source[j] === "\\" ? 2 : 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else if (c === "`") {
      let j = source.indexOf("`", i + 1);
      if (j < 0) j = n - 1;
      out += source.slice(i, j + 1);
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

const FUNC_DECL = /^func[^\S\r\n]*(?:\([^)\n]*\)[^\S\r\n]*)?[A-Za-z_]\w*/;

/**
 * Blank what declares a name rather than uses it, so the name does not keep itself alive: the head of a
 * `func`/method declaration (receiver and name) and the name that opens a `type` declaration or a `type (` entry.
 */
function stripDeclarations(code: string): string {
  const lines = code.split("\n");
  let inTypeBlock = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (inTypeBlock) {
      if (line.startsWith(")")) inTypeBlock = false;
      else lines[i] = line.replace(/^(?: |\t)[A-Za-z_]\w*/, "");
      continue;
    }
    if (/^type[^\S\r\n]*\(/.test(line)) {
      inTypeBlock = true;
    } else if (line.startsWith("type")) {
      lines[i] = line.replace(/^type[^\S\r\n]+[A-Za-z_]\w*/, "");
    } else if (line.startsWith("func")) {
      lines[i] = line.replace(FUNC_DECL, "");
    }
  }
  return lines.join("\n");
}
