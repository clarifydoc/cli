import type { FileAnalysis, SymbolLink } from "../types/analysis.js";

/**
 * Where a decorator (an annotation, an attribute) is applied to a class, a method or a function, as links to the
 * definition it names — relation `decorates`, so a call graph and blast radius can choose to follow it or not.
 *
 * The decorator's name is read from the stored text (`Cron("0 * * * *")` → `Cron`) and resolved the way the file's
 * imports already were: through the import's reference link (which has followed barrels and aliases to the
 * definition), else a function or class of the same file. A dotted name (`app.route`) and a name that resolves to
 * nothing in the project make no link. Properties' decorators are not linked.
 */
const NAME = /^@?\s*([A-Za-z_$][\w$]*)(?![\w$:.-])/;
/** The longest decorator text a link carries (an argument can be a page long). */
const MAX_TEXT = 200;
/**
 * What plugins store in `decorators` that is no source decorator: entity kind and ORM markers (`entity`, `django`),
 * written bare. Markers with a `:` or `-` (`table:users`, `halts-caller`) never read as a name (see `NAME`).
 */
const MARKERS: ReadonlySet<string> = new Set([
  "entity", "table", "enum", "view", "typealias", "embedded", "synthetic",
  "django", "ecto", "diesel", "coredata", "graphql", "openapi", "prisma", "jsight", "laravel", "alembic", "dfm",
]);

const capped = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

export function buildDecoratorLinks(analyses: readonly FileAnalysis[], links: readonly SymbolLink[]): SymbolLink[] {
  const importedAs = new Map<string, SymbolLink>();
  for (const l of links) {
    if (l.relation !== "reference") continue;
    const key = `${l.sourceFile}\0${l.callName}`;
    if (!importedAs.has(key)) importedAs.set(key, l);
  }
  const out: SymbolLink[] = [];
  for (const a of analyses) {
    const applied: Array<{ symbol: string; line: number; decorators: readonly string[] }> = [];
    for (const f of a.functions) if (f.decorators?.length) applied.push({ symbol: f.name, line: f.line, decorators: f.decorators });
    for (const c of a.classes) {
      if (c.decorators?.length) applied.push({ symbol: c.name, line: c.line, decorators: c.decorators });
      for (const m of c.methods) if (m.decorators?.length) applied.push({ symbol: `${c.name}.${m.name}`, line: m.line, decorators: m.decorators });
    }
    if (applied.length === 0) continue;
    const local = new Map<string, { name: string; line: number }>();
    for (const f of a.functions) if (!local.has(f.name)) local.set(f.name, { name: f.name, line: f.line });
    for (const c of a.classes) if (!local.has(c.name)) local.set(c.name, { name: c.name, line: c.line });
    for (const site of applied) {
      for (const text of site.decorators) {
        const name = NAME.exec(text)?.[1];
        if (!name || (MARKERS.has(name) && text.trim().replace(/^@/, "") === name)) continue;
        const imported = importedAs.get(`${a.filePath}\0${name}`);
        const own = imported ? undefined : local.get(name);
        const target = imported
          ? { file: imported.targetFile, symbol: imported.targetSymbol, line: imported.targetLine }
          : own && own.name !== site.symbol ? { file: a.filePath, symbol: own.name, line: own.line } : undefined;
        if (!target) continue;
        out.push({
          sourceFile: a.filePath, sourceSymbol: site.symbol, sourceLine: site.line, callName: name,
          targetFile: target.file, targetSymbol: target.symbol, targetLine: target.line,
          confidence: "EXTRACTED", strategy: "direct", relation: "decorates", decorator: capped(text.replace(/^@\s*/, "").trim()),
        });
      }
    }
  }
  return out;
}
