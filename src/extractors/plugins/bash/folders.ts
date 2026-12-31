import { posix } from "node:path";

/** The script itself: a file in its own folder. No path that holds a `$` leads anywhere. */
const SCRIPT = "./$0";
/** What a variable holds that is a different folder in each way through the script. */
const SEVERAL = "";
/** How many commands may stand in one another in a value. */
const MAX_DEPTH = 8;

/** `$(dirname `, `` `cd ``. Groups: how it opens, the command. */
const OPENING_RE = /^(\$\(|`)\s*(dirname|cd(?:\s+-P)?|readlink\s+-f|realpath)\s+(?:--\s+)?/;
/** `)`, ` && pwd)`, ` || exit 1; pwd -P)`. Groups: what says where `cd` went, how it closes. */
const CLOSING_RE = /^\s*(?:[&\d]?>\s*(?:\/dev\/null|&\d)\s*)*((?:&&|(?:\|\|\s*(?:exit|return)(?:\s+\d+)?\s*)?;)\s*pwd(?:\s+-P)?\s*(?:\|\|\s*(?:exit|return)(?:\s+\d+)?\s*)?)?([)`])/;
/** `$DIR`, `${DIR}`, `${DIR%/*}`, `${DIR%/}`, `${BASH_SOURCE[0]:-$0}`. Groups: the variable, the variable in braces, what follows it. */
const VARIABLE_RE = /^\$(?:BASH_SOURCE\[0\]|(\w+)|\{(\w+)(?:\[[0@*]\])?(%\/\*?|:?-(?:\$\{\w+\}|[^(){}])*)?\})/;
/** The part of a path that names no further value. */
const PLAIN_RE = /^(?:\/[\w.-]+)*\/?/;

interface Known {
  path: string;
  end: number;
}

/** A part of the script that has its own variables, or that may not run. */
interface Scope {
  kind: ScopeKind;
  /** Where its changes begin in the list of all. */
  start: number;
  /** The ways through it that are read, and what each changed variable holds at the end of those that change it. */
  ways: number;
  ends: Map<string, { ways: number; path: string | undefined }>;
  /** One of the ways is always taken. */
  isWhole: boolean;
  locals: Set<string>;
}

/**
 * `own`: what is set there is gone behind it. `choice` and `cases`: one of its ways runs; those of `cases` begin behind its
 * head. `maybe` and `function`: it runs or it does not.
 */
export type ScopeKind = "own" | "choice" | "cases" | "maybe" | "function";

/**
 * The variables of a script that hold a path known from the script's own folder: `.` is that folder, `./kits` one below
 * it, `..` the one above. What is set where the script may not come by leaves the path that was known before it.
 */
export class Folders {
  private readonly known = new Map([["0", SCRIPT], ["BASH_SOURCE", SCRIPT], ["BATS_TEST_DIRNAME", "."]]);
  /** What each change since the first open scope replaced. */
  private readonly changes: { name: string; before: string | undefined }[] = [];
  private readonly scopes: Scope[] = [];

  /** The variable holds what `text` says from here on. */
  assign(name: string, text: string): void {
    const found = this.pathAt(text, 0);
    this.set(name, found?.end === text.length ? found.path : undefined);
  }

  /** The variable holds something that is not known. */
  forget(name: string): void {
    this.set(name, undefined);
  }

  /** `local DIR`: what the function sets it to is gone behind the function. */
  declareLocal(name: string): boolean {
    const scope = this.scopes.filter((s) => s.kind === "function").at(-1);
    scope?.locals.add(name);
    return scope !== undefined;
  }

  enter(kind: ScopeKind): void {
    this.scopes.push({ kind, start: this.changes.length, ways: kind === "cases" ? -1 : 0, ends: new Map(), isWhole: false, locals: new Set() });
  }

  /** The next way through a choice begins (`elif`, `else`, a case). */
  nextWay(isForTheRest: boolean): void {
    const scope = this.scopes.at(-1);
    if (scope?.kind !== "choice" && scope?.kind !== "cases") return;
    this.endWay(scope);
    scope.isWhole ||= isForTheRest;
  }

  leave(): void {
    const scope = this.scopes.pop()!;
    this.endWay(scope);
    if (scope.kind === "own") return;
    for (const [name, end] of scope.ends) {
      if (scope.locals.has(name)) continue;
      const isAlwaysSet = scope.isWhole && end.ways === scope.ways;
      this.set(name, isAlwaysSet ? end.path : either(this.known.get(name), end.path));
    }
  }

  /** The path that `text` starts with, as far as it is a known value. */
  valueAt(text: string, depth = 0): Known | null {
    const opening = OPENING_RE.exec(text);
    if (opening) {
      const inner = depth < MAX_DEPTH ? this.pathAt(text.slice(opening[0].length), depth + 1) : null;
      if (!inner) return null;
      const end = opening[0].length + inner.end;
      const closing = CLOSING_RE.exec(text.slice(end));
      const isCd = opening[2]!.startsWith("cd");
      if (!closing || (closing[2] === "`") !== (opening[1] === "`")) return null;
      if ((closing[1] !== undefined) !== isCd || (isCd && inner.path.includes("$"))) return null;
      const path = inner.path.replace(/\/$/, "");
      return { path: opening[2] === "dirname" ? folderOf(path) : posix.normalize(path), end: end + closing[0].length };
    }
    const variable = VARIABLE_RE.exec(text);
    const path = variable && this.known.get(variable[1] ?? variable[2] ?? "BASH_SOURCE");
    if (!path) return null;
    const end = variable[0].length;
    if (!variable[3]?.startsWith("%")) return { path, end };
    // `${DIR%/*}` takes no more than the slash from `./kits/`.
    if (path.endsWith("/")) return { path: path.slice(0, -1), end };
    return { path: variable[3] === "%/*" ? folderOf(path) : path, end };
  }

  /** A known value and the plain path behind it. Behind a file there is none. */
  private pathAt(text: string, depth: number): Known | null {
    const value = this.valueAt(text, depth);
    if (!value) return null;
    const rest = PLAIN_RE.exec(text.slice(value.end))![0];
    if (rest !== "" && value.path.includes("$")) return null;
    return { path: joined(value.path, rest), end: value.end + rest.length };
  }

  private set(name: string, path: string | undefined): void {
    const before = this.known.get(name);
    if (before === path) return;
    if (this.scopes.length > 0) this.changes.push({ name, before });
    this.put(name, path);
  }

  private put(name: string, path: string | undefined): void {
    if (path === undefined) this.known.delete(name);
    else this.known.set(name, path);
  }

  /** Keeps what the way that ends here changed, and takes the changes back. */
  private endWay(scope: Scope): void {
    const ends = new Map<string, string | undefined>();
    while (this.changes.length > scope.start) {
      const { name, before } = this.changes.pop()!;
      if (!ends.has(name)) ends.set(name, this.known.get(name));
      this.put(name, before);
    }
    scope.ways++;
    for (const [name, path] of ends) {
      const other = scope.ends.get(name);
      scope.ends.set(name, other ? { ways: other.ways + 1, path: either(other.path, path) } : { ways: 1, path });
    }
  }
}

/** What a variable holds behind two ways. One that sets it to something unknown is the way out for a rare case. */
function either(one: string | undefined, other: string | undefined): string | undefined {
  if (one === undefined || one === other) return other;
  if (other === undefined) return one;
  if (one === SEVERAL || other === SEVERAL) return SEVERAL;
  // `./..` as it is written is the `..` that `cd … && pwd` finds.
  const folder = posix.normalize(`${one}/`);
  if (folder !== posix.normalize(`${other}/`)) return SEVERAL;
  return one.endsWith("/") || other.endsWith("/") ? folder : folder.slice(0, -1);
}

/** Two parts of a path with one slash between them, where the second one begins with it. */
export function joined(folder: string, rest: string): string {
  return folder.endsWith("/") && rest.startsWith("/") ? folder + rest.slice(1) : folder + rest;
}

/** The folder a file or a folder is in. */
function folderOf(path: string): string {
  if (path === ".") return "..";
  if (/^\.\.(?:\/\.\.)*$/.test(path)) return `${path}/..`;
  return path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
}
