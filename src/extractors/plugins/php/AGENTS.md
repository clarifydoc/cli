# PHP plugin

Reads `.php` with tree-sitter (parsed through the flat tree copy, `FLAT_TREE_LANGUAGES`); routes, views, Laravel
facades and events, Livewire, Composer packages and service config are PHP's own extractors. The LSP image is
Intelephense. Linking mechanisms shared with other languages stay in [../AGENTS.md](../AGENTS.md).

## Map

- [manifest.ts](manifest.ts) — static facts: `classNamesByEvidence` (namespace evidence, the rule is in its comment), `importsShareScope`, markers. [meta.ts](meta.ts) wires the hooks; [index.ts](index.ts) extracts routes through `RegexLangSpec.extractRoutes`.
- [functions-classes.ts](functions-classes.ts) — functions, classes, properties, mixins (trait conflict clauses), `localTypes` (aliases, loops, rebinding, `inferred`/`choice`; a `new \A\B\Club()` states `typePath` beside the bare `type`); constructor params are found by the method named `__construct`.
- [imports-exports.ts](imports-exports.ts) — `use`, `require`/`include`; [di.ts](di.ts) — container registrations and lookups (`phpLocatorType` keeps a construction's namespace path as `typePath`); [facades.ts](facades.ts) — Laravel facade `staticProxyOf`.
- [member-effects.ts](member-effects.ts) — `fieldWrites`/`throws`/`fieldReads` (`$this->x`, `$this->a->x`, a typed variable); [value-flow.ts](value-flow.ts), [call-hooks.ts](call-hooks.ts) — callable values and call typing; `$this->$m()` runs the own-class methods `$m` is written as in the same function (a literal string or list of strings, through `foreach`; a property the class starts with a literal list and writes nowhere, read as `$this->tasks`), as `this.<name>` seeds — a computed name, a parameter or a property the class writes states nothing.
- [views.ts](views.ts), [blade.ts](blade.ts), [plain-pages.ts](plain-pages.ts), [livewire.ts](livewire.ts) — pages, screens and their requests; a Livewire `wire:click` links to the component method through a dispatch resolver.
- [path-arg-calls.ts](path-arg-calls.ts) — request wrappers joined by core's `expandRequestFactories`; [service-config.ts](service-config.ts) — `config/*.php`, `env()`, Guzzle `base_uri`.
- [routes/](routes/) — Laravel, Symfony, CodeIgniter route readers and resolvers; `laravel-*`, [entities.ts](entities.ts), [data-sources.ts](data-sources.ts), [data-mutations.ts](data-mutations.ts) — Eloquent, migrations, SQL.
- [package-manifests.ts](package-manifests.ts), [packages.ts](packages.ts) — Composer (its autoload map is `installedOwners`); [reachability.ts](reachability.ts) — dead code by name.
- [test-cases.ts](test-cases.ts) — PHPUnit: a public `test*` method of a class extending `…Test`/`…TestCase`, and any public method with `@test` in its docblock or `#[Test]`, is a `case`; `setUp`/`tearDown`/`setUpBeforeClass`/`tearDownAfterClass` and `__construct` (the state its cases use) of such a class are `hook`s; `testHelper` in another class is a helper. A class that extends a base not named like a test (`extends BaseSuite`) is read only through `@test`/`#[Test]`.
- [pest.ts](pest.ts) — Pest: a top-level statement (or one inside a `describe` closure) `it('…', fn)`, `test('…', fn)`, `it('…')->todo()` is a function named by its title path (`describe title › it title`; `it` keeps its word, a `Club::class` title reads `Club`) with `testCase` `case`; `describe` is a `suite` that owns none of its nested registrations' calls; `beforeEach`/`afterEach`/`beforeAll`/`afterAll` are `hook`s; any `->group()` chain around the call is skipped. A case also calls what its `->with(…)` hands it: an inline closure or array, and `->with('clubs')` as a call to the helper function `dataset clubs` that `dataset('clubs', …)` declares (a `helper`, linked by name). A top-level hook has `testCase.scope` `file` (it runs before every case of its file). `uses(Base::class, …)`, `pest()->extend(Base::class)->use(…)->beforeEach(fn)->in('Feature', …)` is a `hook` function that calls the base's `setUp`/`tearDown` and its chained hook closures; with `->in(…)` it is `scope: "folder"` with `under` (the folders as written, relative to the file's own; every case below them at any depth), without it `scope: "file"`. `scopePhpTestMarks` ([test-cases.ts](test-cases.ts)) removes these functions from a production file, so an `it()` helper a script defines is no test.

## Rules

- A class is never guessed by the unique-global name where evidence exists: a fully qualified class keeps its backslashes in the call name and a namespaced free function is `\App\fn()`. A `Factory::getInstance()->m()` chain is typed through the declared return type.
- Link spelling: `url('cars.show')` and Ziggy `route('clubs.show')` are named-route links, resolved through `RouteInfo.name` (Laravel `->name()`, `redirect()->route`).
- A bare call inside a method resolves on the enclosing class and its bases, then the ONE mixed-in trait that defines it; every mixin walk honours `excludes`/`aliases` (`mixinMethodName`).
- Plugins keep no module state. Dead code: PHP is a name-reaching language (`declaredNames`); a Composer library's modules are its API, never judged dead.
- Laravel's `snake` helper stays in this plugin (a run of capitals stays one word, unlike the shared `underscore`).
- Control-flow graphs are exact (`clarifydoc cfg`). The labelled service-config fixture has a Guzzle / `config()` caller with an `archive` decoy.
