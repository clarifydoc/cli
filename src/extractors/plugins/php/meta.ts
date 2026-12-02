import { inlineScriptRequests } from "../shared/inline-script-requests.js";
import { scopeTestMarks } from "../shared/test-attributes.js";
import { extractPhpScheduledJobs } from "./scheduled-jobs.js";
import { phpTaint } from "./taint.js";
import { extractPhpTypeReferences } from "./type-references.js";
import type { LanguagePluginMeta } from "../../../types/language-plugin.js";
import { extendControlFlow } from "../../shared/control-flow-defaults.js";
import { COMMON_PRIMITIVES } from "../../shared/builtin-types.js";
import { phpCallHooks } from "./call-hooks.js";
import { composerPackages } from "./packages.js";
import { bladeImports, extractBladeScreens, extractBladeInteractiveElements } from "./blade.js";
import { phpManifest } from "./manifest.js";
import { PhpExtractor, phpTopLevelLocalTypes } from "./functions-classes.js";
import { phpTopLevelValueFlow } from "./value-flow.js";
import { PhpImportExportExtractor } from "./imports-exports.js";
import { PhpDataSourceExtractor } from "./data-sources.js";
import { PhpMutationExtractor } from "./data-mutations.js";
import { PhpEntityExtractor } from "./entities.js";
import { phpRouteExtractor } from "./routes/index.js";
import { codeigniterRoutesResolver } from "./routes/codeigniter-resolver.js";
import { laravelResourceResolver } from "./routes/laravel-resolver.js";
import { laravelRoutingResolver } from "./routes/laravel-routing.js";
import { phpViewKey, readPhpView } from "./views.js";
import { hasPageMarkup, servedScriptPath } from "./plain-pages.js";
import { CodeIgniterViewResolver } from "./view-resolver.js";
import { LaravelEventResolver } from "./laravel-events.js";
import { LaravelViewResolver } from "./laravel-view-resolver.js";
import { LivewireViewResolver } from "./livewire.js";
import { phpRequestSchema } from "./request-schema.js";
import { phpReachability } from "./reachability.js";
import { phpDiBindings } from "./di.js";
import { PHP_SECURITY_RULES } from "./security-rules.js";
import { extractPhpPathArgCalls } from "./path-arg-calls.js";

const PHP_BUILTINS: ReadonlySet<string> = new Set<string>([
  ...COMMON_PRIMITIVES,
  "int", "float", "bool", "string", "array", "iterable", "callable",
  "mixed", "never", "false", "true",
  "self", "static", "parent",
  "Exception", "Throwable", "Error", "TypeError",
  "stdClass", "Closure", "Generator", "Traversable",
  "ArrayAccess", "Countable", "Iterator", "IteratorAggregate",
]);

/** A `.php` outside `views/` whose markup holds a form, link or inline script. */
const isPlainPage = (relativePath: string, raw: string): boolean => servedScriptPath(relativePath, raw) !== null && hasPageMarkup(raw);

export const phpMeta: LanguagePluginMeta = {
  securityRules: PHP_SECURITY_RULES,
  // Dead-code reachability (see reachability.ts).
  reachability: phpReachability,
  ...phpManifest,
  routes: phpRouteExtractor,
  // `config/routes.php` aliases onto the CodeIgniter convention routes they name.
  routeResolvers: [codeigniterRoutesResolver, laravelResourceResolver, laravelRoutingResolver],
  // A controller's `$this->load->view('x')` reaches that template; a Livewire view's
  // `wire:click` reaches its component's method.
  dispatchResolvers: [new CodeIgniterViewResolver(), new LaravelEventResolver(), new LaravelViewResolver(), new LivewireViewResolver()],
  // A plain-PHP view template (`views/**.php`, not Blade) is read for the page
  // around its code: forms, links, inline AJAX and the screen (views.ts).
  // An `.inc` is PHP only when it holds a PHP tag: Delphi's `{$I x.inc}` compiler switches and
  // fragments share the extension.
  // A Blade template's inline `<script>` requests are the page's (`window.axios.put('api/v1/…')`), and
  // the scripts its `@vite([...])` directive loads and the views it extends, includes and renders are its imports.
  preprocess: (rawSource, relativePath) =>
    /\.inc$/i.test(relativePath) && !/<\?(?:php\b|=)/i.test(rawSource) ? { skip: "an .inc with no PHP in it" }
      : /\.blade\.php$/i.test(relativePath)
        ? {
            sourceText: rawSource,
            language: "php",
            postExtract: (analysis, raw) => {
              if (/<script\b/i.test(raw)) analysis.dataSources.push(...inlineScriptRequests(raw.split(/\r?\n/)));
              analysis.imports.push(...bladeImports(raw));
            },
          }
      : phpViewKey(relativePath) === null && !isPlainPage(relativePath, rawSource) ? null : { sourceText: rawSource, language: "php", postExtract: (analysis, raw) => readPhpView(analysis, raw) },
  functionsClasses: new PhpExtractor(),
  importsExports: new PhpImportExportExtractor(),
  dataSources: new PhpDataSourceExtractor(),
  dataMutations: new PhpMutationExtractor(),
  entities: new PhpEntityExtractor(),
  builtinTypes: PHP_BUILTINS,
  requestSchema: phpRequestSchema,
  knownPackages: composerPackages,
  complexity: {
    branchNodes: new Set([
      "if_statement", "while_statement", "for_statement", "foreach_statement",
      "switch_case", "catch_clause",
    ]),
    logicalOps: new Set(["&&", "||", "??"]),
    nestingNodes: new Set(["anonymous_function", "anonymous_function_creation_expression", "arrow_function"]),
  },
  // PHP is C-family with its own vocabulary: the block is a
  // `compound_statement`, an `if`'s then-branch is its `body` (the shared
  // field aliases cover that), and an `elseif` chain is flattened onto the
  // parent `if` as repeated `alternative` fields, the way Python does it.
  controlFlow: extendControlFlow([
    ["compound_statement", "block"],
    ["else_if_clause", "branch"],
    ["switch_block", "block"],
    ["case_statement", "case"],
    ["default_statement", "case"],
    // PHP 8 made `throw` an expression; it is still a statement in effect.
    ["throw_expression", "throw"],
    ["anonymous_function", "nested-function"],
    ["anonymous_function_creation_expression", "nested-function"],
    ["arrow_function", "nested-function"],
    ["method_declaration", "nested-function"],
    ["function_definition", "nested-function"],
    ["function_static_declaration", "nested-function"],
  ]),
  // Laravel names a Blade view by dots under `resources/views` (`view('clubs.show')`), CodeIgniter a
  // plain-PHP view by its path under `views/` (`$this->load->view('clubs/edit')`).
  templatePaths: (name) => {
    if (!/^[\w-]+(?:[./][\w-]+)*$/.test(name) || /\.php$/.test(name)) return [];
    const out = name.includes("/") ? [`views/${name}.php`] : [`views/${name.replace(/\./g, "/")}.blade.php`];
    if (!name.includes(".")) out.push(`views/${name}.php`);
    return out;
  },
  ast: {
    // Laravel and Symfony scheduled jobs: entry points a clock runs.
    entryPoints: (_tree, sourceText) => extractPhpScheduledJobs(sourceText),
    // PHPUnit marks are kept for test files only.
    testCases: (_functions, classes, isTestFile) => scopeTestMarks(classes, isTestFile),
    // Request input followed to a dangerous call inside each request handler.
    taint: phpTaint,
    // `Rules::GOAL` (also in a property default): the class a constant is read through.
    typeReferences: extractPhpTypeReferences,
    // Blade templates (.blade.php) surface as UI screens; interactive elements
    // are content-gated on Blade directives (the hook receives no file path).
    screens: (_tree, sourceText, filePath) => extractBladeScreens(sourceText, filePath),
    interactiveElements: (_tree, sourceText) => extractBladeInteractiveElements(sourceText),
    // Call sites of a project request wrapper (`$connection->request(Verb::GET, "/x")`).
    pathArgCalls: extractPhpPathArgCalls,
    // Laravel / Symfony / PHP-DI container registrations (see di.ts).
    diBindings: (tree, sourceText) => phpDiBindings(tree, sourceText),
    // A page's top-level `$repo = new ClubRepo();` types the calls its own statements and markup make.
    topLevelLocalTypes: (tree, sourceText) => phpTopLevelLocalTypes(tree, sourceText),
    // A script's own statements: a callable stored at the top and run later (core joins them to the file's `<setup>`).
    moduleValueFlow: (tree) => phpTopLevelValueFlow(tree.rootNode),
    // `namespace App\Support;` — where `money()` and `use function …\money` look.
    declaredNamespace: (tree) => {
      const ns = tree.rootNode.namedChildren.find((c) => c.type === "namespace_definition");
      return ns?.childForFieldName("name")?.text ?? ns?.namedChildren.find((c) => c.type === "namespace_name")?.text ?? null;
    },
  },
  calls: phpCallHooks,
};
