import type { PreprocessOutcome } from "../../../types/language-plugin.js";
import {
  parseSvelteSfc,
  extractSvelteFunctionProps,
  extractSvelteInteractiveElements,
} from "../../../parsers/svelte-sfc.js";
import { extractScriptBlocks } from "../../../parsers/template-tree.js";
import { destructuredProps } from "../../shared/destructuring.js";
import { writtenImportedBindings } from "./dispatch-map-props.js";
import { routeFromSegments } from "./routes/file-routes.js";
import { markTemplateCalls, withMarkupExpressions } from "./markup-expressions.js";
import { blankExceptScripts } from "../../../parsers/vue-sfc.js";

/**
 * Svelte SFC preprocessing: parse the `<script>` block as the file's source,
 * and merge markup data (component tree, interactive elements, component
 * usages) back into the analysis after extraction. Mirrors `vuePreprocess`.
 */
export function sveltePreprocess(
  rawSource: string,
  relativePath: string,
): PreprocessOutcome | { skip: string } | null {
  if (!relativePath.endsWith(".svelte")) return null;

  const sfc = parseSvelteSfc(rawSource);
  // A markup-only component (no <script>) is still a component: its template
  // renders children and carries buttons, and it is a file a parent imports.
  // Skipping it hid all of that — and made a dead one impossible to report.
  // The blanked source parses as an empty program.

  const scriptsOnly = blankExceptScripts(rawSource);
  const sourceText = withMarkupExpressions(rawSource, withAwaitedExpressions(rawSource, scriptsOnly), "svelte");
  return {
    // Full source with non-script blanked out, so extracted line/column numbers
    // are absolute to the .svelte file (not relative to a sliced-out script).
    sourceText,
    language: sfc.scriptLang,
    embedded: true,
    postExtract(analysis) {
      markTemplateCalls(analysis, scriptsOnly, sourceText);
      // A .svelte file is a component with an implicit default export.
      if (!analysis.exports.some((e) => e.name === "default")) {
        analysis.exports.push({ name: "default", kind: "default", line: 1 });
      }

      // Nested component tree (consumed by the screen builder).
      analysis.templateTree = sfc.templateTree;

      if (sfc.template) {
        analysis.interactiveElements.push(
          ...extractSvelteInteractiveElements(sfc.template, svelteKitPagePath(relativePath)),
        );
      }

      // The props the script takes (`let { onClose: close } = $props()`, `export let release`), and the functions the
      // template hands a child under any name: the resolver joins the child's call of the prop to the function.
      const taken = svelteScriptProps(rawSource);
      if (taken.names.length > 0) analysis.declaredProps = taken.names;
      if (Object.keys(taken.locals).length > 0) analysis.propLocals = taken.locals;
      if (sfc.template && /<[A-Z]|<[a-z]\w*\./.test(sfc.template)) {
        const own = new Set(analysis.functions.filter((f) => f.name !== "<setup>" && !f.name.includes(".")).map((f) => f.name));
        const imported = writtenImportedBindings(analysis.imports);
        const handed = extractSvelteFunctionProps(sfc.template, (name) => own.has(name) || imported.has(name));
        if (handed.length > 0) analysis.functionProps = [...(analysis.functionProps ?? []), ...handed];
      }

      for (const comp of sfc.templateComponents) {
        const importSource =
          analysis.imports.find((imp) => imp.specifiers.includes(comp.name))?.source ?? null;
        if (!analysis.subComponents.some((sc) => sc.name === comp.name)) {
          analysis.subComponents.push({
            name: comp.name,
            importSource,
            props: comp.props,
            line: comp.line,
          });
        }
      }
    },
  };
}

/**
 * A template's `{#await getAlbum({ id })}` runs its expression when the
 * component renders: kept in the parsed text at its own place, as a top-level
 * statement (`getAlbum({ id });`), so its calls are the component's `<setup>`
 * calls like those of its script. The block syntax around it is blanked.
 */
function withAwaitedExpressions(raw: string, blanked: string): string {
  if (!raw.includes("{#await")) return blanked;
  let out = blanked;
  for (const m of raw.matchAll(/\{#await\s+/g)) {
    const start = m.index!;
    // Only in the template: the blanked text is blank there.
    if (blanked[start] !== " " && blanked[start] !== "\n") continue;
    const exprStart = start + m[0].length;
    let depth = 0;
    let end = -1;
    for (let i = exprStart; i < raw.length; i++) {
      const ch = raw[i]!;
      if (ch === '"' || ch === "'" || ch === "`") {
        for (i++; i < raw.length && raw[i] !== ch; i++) if (raw[i] === "\\") i++;
        continue;
      }
      if (ch === "(" || ch === "[" || ch === "{") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (ch === "}") {
        if (depth === 0) { end = i; break; }
        depth--;
      }
    }
    if (end < 0) continue;
    // `{#await promise then value}` / `{#await promise catch e}`: the promise only.
    const tail = /\s(?:then|catch)\b[^]*$/.exec(raw.slice(exprStart, end));
    const exprEnd = tail ? exprStart + tail.index : end;
    const expr = raw.slice(exprStart, exprEnd);
    if (!expr.trim() || expr.includes("\n\n")) continue;
    out = out.slice(0, exprStart) + expr + ";" + out.slice(exprEnd + 1);
  }
  return out;
}

/** The URL a SvelteKit `+page.svelte` is served at, or undefined for any other component. */
function svelteKitPagePath(relativePath: string): string | undefined {
  const m = relativePath.replace(/\\/g, "/").match(/^(?:src\/)?routes\/(.*)\+page\.svelte$/);
  return m ? routeFromSegments(m[1]!) : undefined;
}

/** The end of the string, template literal or comment starting at `i`, or `i` when none does. */
function skipLiteral(s: string, i: number): number {
  const ch = s[i];
  if (ch === "'" || ch === '"') {
    let j = i + 1;
    while (j < s.length && s[j] !== ch && s[j] !== "\n") j += s[j] === "\\" ? 2 : 1;
    return j + 1;
  }
  if (ch === "`") {
    let j = i + 1;
    while (j < s.length && s[j] !== "`") {
      if (s[j] === "\\") j += 2;
      else if (s[j] === "$" && s[j + 1] === "{") {
        const end = matchBrace(s, j + 1);
        if (end < 0) return s.length;
        j = end + 1;
      } else j++;
    }
    return j + 1;
  }
  if (ch === "/" && s[i + 1] === "/") {
    const nl = s.indexOf("\n", i);
    return nl < 0 ? s.length : nl;
  }
  if (ch === "/" && s[i + 1] === "*") {
    const end = s.indexOf("*/", i + 2);
    return end < 0 ? s.length : end + 2;
  }
  return i;
}

/** `text` with each comment blanked, strings and template literals kept. */
function withoutComments(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; ) {
    const end = skipLiteral(text, i);
    const piece = text.slice(i, end > i ? end : i + 1);
    out += end > i && text[i] === "/" ? " " : piece;
    i = end > i ? end : i + 1;
  }
  return out;
}

/** The index of the `}` closing the `{` at `open`, literals and comments skipped; -1 when none. */
function matchBrace(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; ) {
    const skipped = skipLiteral(s, i);
    if (skipped !== i) { i = skipped; continue; }
    if (s[i] === "{") depth++;
    else if (s[i] === "}" && --depth === 0) return i;
    i++;
  }
  return -1;
}

/**
 * The index of the `=` ending the type annotation that starts at the `:` at `colon` (brackets, angles, literals and
 * `=>` skipped), or -1 at a `;` or the end of the text.
 */
function annotationEnd(s: string, colon: number): number {
  let depth = 0;
  for (let i = colon + 1; i < s.length; ) {
    const skipped = skipLiteral(s, i);
    if (skipped !== i) { i = skipped; continue; }
    const ch = s[i]!;
    if (ch === "=" && s[i + 1] === ">") { i += 2; continue; }
    if (ch === "(" || ch === "[" || ch === "{" || ch === "<") depth++;
    else if (ch === ")" || ch === "]" || ch === "}" || ch === ">") depth--;
    else if (depth <= 0 && ch === "=") return i;
    else if (depth <= 0 && ch === ";") return -1;
    i++;
  }
  return -1;
}

/**
 * The props a Svelte component takes, from the file's instance `<script>` (a `context="module"` block holds the
 * module's own exports): the keys of `let { a, b: local = fallback, ...rest } = $props()` (the local a renamed one
 * is called by) and each `export let name`. A component taking `$props()` whole names none.
 */
export function svelteScriptProps(raw: string): { names: string[]; locals: Record<string, string> } {
  const names: string[] = [];
  const locals: Record<string, string> = {};
  const script = extractScriptBlocks(raw)
    .filter((b) => !/\bcontext\s*=\s*["']module["']|(?:^|\s)module(?:\s|=|$)/.test(b.attrs))
    .map((b) => b.content)
    .join("\n");
  for (const m of script.matchAll(/\b(?:let|const)\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const close = matchBrace(script, open);
    if (close < 0) continue;
    // After the pattern: an optional type annotation, then the rune.
    let at = close + 1;
    while (/\s/.test(script[at] ?? "")) at++;
    if (script[at] === ":") {
      at = annotationEnd(script, at);
      if (at < 0) continue;
    }
    if (script[at] !== "=" || !/^=\s*\$props\s*\(\s*\)/.test(script.slice(at, at + 40))) continue;
    for (const [prop, local] of destructuredProps(withoutComments(script.slice(open, close + 1)))) {
      names.push(prop);
      if (local && local !== prop) locals[prop] = local;
    }
  }
  for (const m of script.matchAll(/^[ \t]*export\s+let\s+([A-Za-z_$][\w$]*)/gm)) names.push(m[1]!);
  return { names: [...new Set(names)], locals };
}
