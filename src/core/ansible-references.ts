import { posix } from "node:path";
import type { FileReference } from "../types/analysis.js";
import { stripComment, unquote } from "./deployment.js";

/**
 * The repository files an Ansible playbook, or a role's task file, names — read as plain text, one forward line pass,
 * no YAML parse (a block scalar's body is skipped by indent). Pure functions; `infraReferences` resolves the paths.
 *
 *   `ansible-src`  the controller-side `src` of `template`, `copy`, `unarchive` (and their `win_` / `ansible.builtin.` /
 *                  `ansible.windows.` spellings) — as `src: x` or the inline `src=x` — and the file `script:` runs;
 *                  not an edge: `remote_src`, `content:`, a URL, a `{{ … }}` / `{% … %}` / `$VAR` path, an absolute or `~` path.
 *   `include`      `import_playbook`, `import_tasks`, `include_tasks`, `include_vars` (as a scalar or `file:`), the legacy
 *                  `include:` scalar, and a play's `vars_files` items.
 *   `role`         a play's `roles:` items (`- name`, `- role: name`, `- { role: name }`), and `include_role` / `import_role` `name:`;
 *                  the path is the role's name, the caller resolves it to the role's `tasks/main.yml`.
 *
 * A file is an Ansible file only by its shape (`isPlaybook`: a top-level list whose item holds `hosts:` or `import_playbook:`)
 * or its place (`isRoleTaskFile`: `roles/<name>/tasks|handlers/<file>.yml`), never by its name: a workflow, a compose file
 * and a Kubernetes manifest are not read.
 */

/** One reference as the Ansible file states it. */
export interface AnsibleReference {
  construct: Extract<FileReference["construct"], "ansible-src" | "include" | "role">;
  /** The path as written (a role's name for `role`). */
  path: string;
  /** Which module named it, so the resolver searches `templates/` or `files/` first. */
  module?: string;
  line: number;
}

const PLAY_KEY_RE = /^(?:hosts|import_playbook|ansible\.builtin\.import_playbook):/;

/** A playbook: a top-level list (`- ` at column 0) whose item has a `hosts:` or `import_playbook:` key at the item's key column. */
export function isPlaybook(text: string): boolean {
  if (!text.includes("hosts") && !text.includes("import_playbook")) return false;
  let keyCol = -1;
  let from = 0;
  while (from <= text.length) {
    let to = text.indexOf("\n", from);
    if (to < 0) to = text.length;
    const line = text.slice(from, text.charCodeAt(to - 1) === 13 ? to - 1 : to);
    from = to + 1;
    if (line.charCodeAt(0) === 45 /* - */ && line.startsWith("---") === false) {
      const m = /^-([ \t]+)(\S.*)$/.exec(line);
      if (!m) { keyCol = -1; continue; }
      keyCol = 1 + m[1]!.length;
      if (PLAY_KEY_RE.test(m[2]!)) return true;
      continue;
    }
    if (keyCol < 0) continue;
    const indent = line.length - line.trimStart().length;
    if (indent === keyCol && PLAY_KEY_RE.test(line.slice(indent))) return true;
    if (indent === 0 && line.trim() !== "" && line.charCodeAt(0) !== 35 /* # */) keyCol = -1;
  }
  return false;
}

/** `roles/<name>/tasks/<file>.yml` or `…/handlers/<file>.yml`: a role's task file, read without a playbook around it. */
export const isRoleTaskFile = (file: string): boolean => /(?:^|\/)roles\/[^/]+\/(?:tasks|handlers)\/[^/]+\.ya?ml$/.test(file);

/** The role's folder of a file under `roles/<name>/`, else undefined. */
export function roleRootOf(file: string): string | undefined {
  const m = /^(.*?(?:^|\/)roles\/[^/]+)\//.exec(file);
  return m ? m[1] : undefined;
}

const SRC_MODULES = /^(?:ansible\.(?:builtin|windows)\.)?(?:win_)?(?:template|copy|unarchive|script)$/;
const INCLUDE_MODULES = /^(?:ansible\.(?:builtin|legacy)\.)?(?:import_tasks|include_tasks|include_vars|include|import_playbook)$/;
const ROLE_MODULES = /^(?:ansible\.builtin\.)?(?:include_role|import_role)$/;
const KEY_RE = /^([\w.]+):(?:[ \t]+(\S.*))?$/;
const SCALAR_REFUSED_RE = /\{\{|\{%/;

/** A YAML scalar as written after its key: the comment cut, the surrounding quotes dropped. */
export const yamlScalar = (raw: string): string => unquote(stripComment(raw));

const INLINE_ARG_RES = new Map<string, RegExp>();

/** The first `key=value` argument of an inline module line (`src=a.j2 dest=/x`), the value unquoted. */
function inlineArg(args: string, key: string): string | undefined {
  let re = INLINE_ARG_RES.get(key);
  if (!re) { re = new RegExp(`(?:^|[ \\t])${key}=("[^"]*"|'[^']*'|\\S+)`); INLINE_ARG_RES.set(key, re); }
  const m = re.exec(args);
  return m ? unquote(m[1]!) : undefined;
}
const truthy = (v: string | undefined): boolean => v !== undefined && /^(?:yes|true|on|1)$/i.test(v.trim());

/** What a module's block form collects before it is flushed: the keys at the first child column. */
interface Block {
  module: string;
  kind: "src" | "include" | "role";
  keyCol: number;
  childCol: number;
  line: number;
  src?: string;
  remote: boolean;
}

/** The references of one playbook or task file, in line order. Linear: each line is looked at once. */
export function ansibleNames(text: string): AnsibleReference[] {
  const out: AnsibleReference[] = [];
  const lines = text.split(/\r?\n/);
  let blockIndent = -1;
  // A `vars:` map: module-looking keys inside it are data, not tasks.
  let varsCol = -1;
  let block: Block | undefined;
  // A `roles:` / `vars_files:` list: the key's column and what its items are.
  let list: { keyCol: number; kind: "role" | "include"; itemCol: number } | undefined;
  const emit = (kind: Block["kind"], path: string, module: string, line: number): void => {
    out.push(kind === "src" ? { construct: "ansible-src", path, module, line } : { construct: kind, path, line });
  };
  const flush = (): void => {
    if (block && block.src !== undefined && !block.remote && !SCALAR_REFUSED_RE.test(block.src)) emit(block.kind, block.src, block.module, block.line);
    block = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === "" || indent > blockIndent) continue;
      blockIndent = -1;
    }
    if (line.trim() === "" || line.charCodeAt(indent) === 35) continue;
    if (block && indent <= block.keyCol) flush();
    if (varsCol >= 0) {
      if (indent > varsCol) continue;
      varsCol = -1;
    }
    const dash = /^[ \t]*-[ \t]+/.exec(line);
    if (list) {
      if (indent < list.keyCol || (indent === list.keyCol && !dash)) list = undefined;
      else if (dash) {
        if (list.itemCol < 0) list.itemCol = indent;
        // A dash deeper than the list's own items belongs to a value inside an item (`vars:` lists).
        if (indent !== list.itemCol) continue;
        const item = line.slice(dash[0].length);
        let name: string | undefined;
        const flow = /^\{[ \t]*(?:role|name):[ \t]*("[^"]*"|'[^']*'|[^,}\s]+)/.exec(item);
        const keyed = /^(?:role|name):[ \t]*(\S.*)$/.exec(item);
        if (flow) name = unquote(flow[1]!);
        else if (keyed) name = yamlScalar(keyed[1]!);
        else if (!/^[\w.-]+:/.test(item) && !item.startsWith("{")) name = yamlScalar(item);
        if (name && !SCALAR_REFUSED_RE.test(name)) out.push({ construct: list.kind, path: name, line: i + 1 });
        continue;
      } else continue;
    }
    if (/:[ \t]*[|>][+-]?\d*[ \t]*(?:#.*)?$/.test(line)) { blockIndent = indent; continue; }
    const keyCol = dash ? dash[0].length : indent;
    if (block) {
      // A child key of the open module block, at its first child column.
      if (block.childCol < 0 && indent > block.keyCol) block.childCol = indent;
      if (indent === block.childCol) {
        const c = KEY_RE.exec(line.slice(indent));
        if (c && c[2] !== undefined) {
          const v = yamlScalar(c[2]);
          if (block.kind === "src" ? c[1] === "src" || ((c[1] === "cmd" || c[1] === "_raw_params") && /script$/.test(block.module)) : block.kind === "role" ? c[1] === "name" : c[1] === "file" || c[1] === "_raw_params") block.src = block.kind === "src" && c[1] !== "src" ? v.split(/[ \t]/)[0] : v;
          if (c[1] === "remote_src" && truthy(v)) block.remote = true;
        }
      }
      if (indent > block.keyCol) continue;
    }
    const m = KEY_RE.exec(line.slice(keyCol));
    if (!m) continue;
    const key = m[1]!;
    const value = m[2] === undefined ? undefined : yamlScalar(m[2]);
    if (key === "vars" && value === undefined) { varsCol = keyCol; continue; }
    if (key === "roles" && value === undefined) { list = { keyCol, kind: "role", itemCol: -1 }; continue; }
    if (key === "vars_files" && value === undefined) { list = { keyCol, kind: "include", itemCol: -1 }; continue; }
    const kind = SRC_MODULES.test(key) ? "src" : INCLUDE_MODULES.test(key) ? "include" : ROLE_MODULES.test(key) ? "role" : undefined;
    if (kind === undefined) continue;
    if (value === undefined || value === "") { block = { module: key.replace(/^.*\./, ""), kind, keyCol, childCol: -1, line: i + 1, remote: false }; continue; }
    // The scalar form. A flow map (`{ src: x }`) is left alone.
    if (value.startsWith("{") || kind === "role") continue;
    const module = key.replace(/^.*\./, "");
    let path: string | undefined;
    let remote = false;
    if (kind === "src" && /^(?:win_)?script$/.test(module)) path = value.split(/[ \t]/)[0];
    else if (kind === "src") { path = inlineArg(value, "src"); remote = truthy(inlineArg(value, "remote_src")); }
    else path = /(?:^|[ \t])file=/.test(value) ? inlineArg(value, "file") : value.split(/[ \t]/)[0];
    if (path && !remote && !SCALAR_REFUSED_RE.test(path)) {
      emit(kind, path, module, i + 1);
    }
  }
  flush();
  return out;
}

/** Whether a repo-relative path names a YAML file. */
export const isYamlPath = (p: string): boolean => /\.ya?ml$/i.test(p);

/** The folder of a repo-relative file, `""` for the root. */
export const folderOf = (f: string): string => { const d = posix.dirname(f); return d === "." ? "" : d; };
