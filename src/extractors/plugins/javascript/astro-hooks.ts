import type { PreprocessOutcome } from "../../../types/language-plugin.js";
import { astroAssetRefs, blankExceptAstroCode, parseAstro } from "../../../parsers/astro-sfc.js";
import { extractHtmlInteractiveElements } from "../html/index.js";
import { markTemplateCalls, withMarkupExpressions } from "./markup-expressions.js";
import { keepSourceColumns, materializeElementRequests } from "../shared/element-requests.js";

/**
 * Astro component preprocessing: the frontmatter and the `<script>` blocks are the file's source (the rest
 * blanked, so lines stay the file's own); the markup's component tags, forms and links are merged back
 * into the analysis after extraction. Mirrors `sveltePreprocess`.
 */
export function astroPreprocess(rawSource: string, relativePath: string): PreprocessOutcome | { skip: string } | null {
  if (!relativePath.endsWith(".astro")) return null;
  const parsed = parseAstro(rawSource);
  const codeOnly = blankExceptAstroCode(rawSource);
  const sourceText = withMarkupExpressions(rawSource, codeOnly, "astro");
  return {
    sourceText,
    language: "typescript",
    embedded: true,
    postExtract(analysis) {
      markTemplateCalls(analysis, codeOnly, sourceText);
      // A `.astro` file is a component with an implicit default export.
      if (!analysis.exports.some((e) => e.name === "default")) analysis.exports.push({ name: "default", kind: "default", line: 1 });
      // `getStaticPaths` runs when the page is built, for the page: what it calls is the page's own.
      const paths = analysis.functions.find((f) => f.name === "getStaticPaths");
      if (paths) {
        const call = { name: "getStaticPaths", kind: "internal" as const, target: null, line: paths.line };
        const setup = analysis.functions.find((f) => f.name === "<setup>");
        if (setup) setup.calls.push(call);
        else analysis.functions.unshift({ name: "<setup>", params: [], returnType: null, isAsync: false, isExported: false, decorators: [], calls: [call], line: 1, endLine: 1 });
      }
      // `<script src>` / `<link href>` load files the page depends on.
      for (const ref of astroAssetRefs(rawSource)) {
        if (!analysis.imports.some((i) => i.source === ref.source))
          analysis.imports.push({ source: ref.source, specifiers: [], isDefault: false, isNamespace: false, isType: false, line: ref.line });
      }
      analysis.templateTree = parsed.templateTree;
      const markupLines = parsed.markup.split("\n");
      const found = extractHtmlInteractiveElements(markupLines, { requests: true });
      keepSourceColumns(found, markupLines, rawSource.split("\n"));
      analysis.interactiveElements.push(...found);
      materializeElementRequests(analysis);
      for (const comp of parsed.templateComponents) {
        const importSource = analysis.imports.find((imp) => imp.specifiers.includes(comp.name))?.source ?? null;
        if (!analysis.subComponents.some((sc) => sc.name === comp.name)) analysis.subComponents.push({ name: comp.name, importSource, props: comp.props, line: comp.line });
      }
    },
  };
}
