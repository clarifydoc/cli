/** One target call of a `Package.swift`: its kind (`target`, `testTarget`, …), the text of its arguments and its `name:` and `path:`. */
interface ManifestTarget { kind: string; args: string; name: string; path?: string }

/** The directory of the manifest at `filePath` (""), or null where it is no `Package.swift`. */
const manifestDir = (filePath: string): string | null =>
  /(?:^|\/)Package\.swift$/.test(filePath) ? filePath.slice(0, Math.max(0, filePath.lastIndexOf("/"))) : null;

/** `path` below `base`, project-relative; null where it leaves the package. */
function below(base: string, path: string): string | null {
  const parts = [...base.split("/"), ...path.split("/")].filter((p) => p && p !== ".");
  return parts.includes("..") ? null : parts.join("/");
}

/**
 * The target calls (`kinds`, a regex alternation) of a manifest that write their name as one literal, `path:` read likewise. A call inside another
 * one's arguments (`dependencies: [.target(name: "Club")]`) only refers to a target and is none.
 */
function manifestTargets(lines: string[], kinds: string): ManifestTarget[] {
  const text = lines.map((l) => l.replace(/(^|\s)\/\/.*$/, "$1")).join("\n");
  const out: ManifestTarget[] = [];
  const open = new RegExp(`\\.(${kinds})\\s*\\(`, "g");
  for (let m = open.exec(text); m; m = open.exec(text)) {
    // The call's own arguments: to the parenthesis that balances the opening one, strings skipped.
    let depth = 1;
    let i = open.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      const c = text[i]!;
      if (c === '"') { i++; while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1; }
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    if (depth > 0) continue;
    const args = text.slice(open.lastIndex, i - 1);
    open.lastIndex = i;
    const name = /^\s*name\s*:\s*"([^"\\]+)"(?=\s*(?:,|$))/.exec(args)?.[1];
    // `path:` as this call's own argument, not one of a nested `.process(…)` resource rule (those say `.copy("x")`).
    const path = /(?:^|[\s,])path\s*:\s*"([^"\\]+)"(?=\s*(?:,|$))/.exec(args.replace(/\.(?:process|copy|embedInCode)\s*\([^)]*\)/g, ""))?.[1];
    if (name) out.push({ kind: m[1]!, args, name, ...(path ? { path } : {}) });
  }
  return out;
}

/**
 * The test targets a `Package.swift` gives a directory of their own: `.testTarget(name: "LeagueTests", path: "Tests/Custom")`
 * → `{ name: "LeagueTests", dir: "Tests/Custom" }`, the directory made project-relative from the manifest's own. A
 * target without `path:` sits on the default `Tests/<name>`, which the test command reads from the file's path, so it
 * is left out. Only a file named `Package.swift`, and only the arguments of the `.testTarget(` call itself.
 */
export function swiftTestTargets(lines: string[], filePath: string): Array<{ name: string; dir: string }> {
  const base = manifestDir(filePath);
  if (base === null) return [];
  return manifestTargets(lines, "testTarget").flatMap(({ name, path }) => {
    const dir = path === undefined ? null : below(base, path);
    return dir === null ? [] : [{ name, dir }];
  });
}

/**
 * The modules a `Package.swift` declares (`FileAnalysis.declaredModules`): each target under the name an import writes
 * (`league-core` is `league_core`), in its `path:` or the default `Sources/<name>` / `Tests/<name>`. Left out where the
 * directory does not say which files are the target's: `sources:` or an `exclude:` of a folder picks some of them, the
 * path is the package's own directory, or `path:` is no literal. A directory two targets share names neither.
 */
export function swiftDeclaredModules(lines: string[], filePath: string): Array<{ name: string; dir: string }> {
  const base = manifestDir(filePath);
  if (base === null) return [];
  const byDir = new Map<string, string | null>();
  for (const { kind, args, name, path } of manifestTargets(lines, "target|executableTarget|testTarget|macro")) {
    const dir = below(base, path ?? `${kind === "testTarget" ? "Tests" : "Sources"}/${name}`);
    if (!dir || dir === base) continue;
    const unread = /(?:^|[\s,])sources\s*:/.test(args) || (path === undefined && /(?:^|[\s,])path\s*:/.test(args)) || excludesFolder(args);
    byDir.set(dir, byDir.has(dir) || unread ? null : name.replace(/\W/g, "_"));
  }
  return [...byDir].flatMap(([dir, name]) => (name ? [{ name, dir }] : []));
}

/** Whether a target's `exclude:` may leave out a folder of sources: an entry that is no file name, or a list that is no literal. */
function excludesFolder(args: string): boolean {
  const at = /(?:^|[\s,])exclude\s*:\s*/.exec(args);
  if (!at) return false;
  const list = /^\[([^\]]*)\]\s*(?:,|$)/.exec(args.slice(at.index + at[0].length));
  return !list || [...list[1]!.matchAll(/"([^"]*)"/g)].some((e) => !/\.\w+$/.test(e[1]!)) || /[^\s,]/.test(list[1]!.replace(/"[^"]*"/g, ""));
}
