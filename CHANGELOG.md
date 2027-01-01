# Changelog

User-facing changes to the `clarifydoc` CLI, its MCP server and its library exports. Earlier versions are
recorded in the git history only.

## Unreleased

### Changed

- **New license.** ClarifyDoc moves from the MIT License to the [Apache License 2.0](LICENSE). It stays open source and
  free, commercial use included. New: who passes it or a work based on it on to others keeps the attribution in
  `NOTICE` and marks the files they changed. Version 1.4.0 and earlier stay under the MIT License.

### Added

- **Assembly** (`.asm`, and the `.inc` files it includes): procedures, calls, jumps and includes of MASM, with the
  16-bit and driver macros, linked across files and to and from C by name. A `.def` file says what a program exports.
  A call through a table of procedures reaches each of them, a call a macro makes names the macro, and `int 21h` with a
  known number is a call of the named system service: the report's Call Traces shows the services each procedure asks for
  and finds the procedures that ask for one. Structures are types with their fields.
- **Windows resource scripts** (`.rc`, `.dlg`): every dialog and menu is a screen with its controls and a drawing. C and
  C++ code that opens a dialog, the procedure or MFC class that answers it and the function behind a button are linked to it.
- `NOTICE` and `THIRD-PARTY-NOTICES.md`: the attribution to keep, and where the license of each component of others is.

### Fixed

- **C for 16-bit Windows:** files with `far`/`near` types, `_asm` blocks, old-style definitions or a Ctrl-Z at the end are
  read by the grammar and no longer lose functions and calls.
- **Rust:** a file with an `unsafe extern` block is read by the grammar like any other.
- **Go and Rust files with a syntax error** are read by their lines at once. A Rust condition that had lost a bracket could
  hold the analysis up until its deadline, and the file was missing from the map. A method on a line of its own is named by
  what it is called on, and never taken for a function of the same name. The parser that read such files before
  is still there: `--feature antlr:go`, `--feature antlr:rust`.
- **Go:** a file with a method that has type parameters of its own (`func (c *Club) Pick[T any](…)`) is read by the grammar. A
  value that goes on over the next lines (`club, err := league.Find(` … `)`) gives its variable a type, so the calls on it
  are linked. What a comment or a string holds is no field, type or column.
- **Duplicated code:** two copies are found when an unrelated function of the same outline stands before them, so a report can
  list more groups than before.
- **Complexity:** in Rust an `if`, a loop or a `match` counts wherever its value goes. In several languages a method named like
  an operator (`first.or(second)`) is none.
- **Dart:** a name that an import hides (`hide signPlayer`) no longer takes the call of its namesake, and an import without
  `./` reaches a generated module.
- **Security findings:** a function named `eval` that is declared over two lines is no use of `eval`.
- **Request input followed into helpers** that an object or a variable holds, and not into a nested function whose parameter has
  the same name.
- **Several screens in one file:** the report lists each of them, with the controls of its own, and names the code that
  opens it. The screen specs do the same.

## 1.4.0 — 2026-12-22

Extractor 1.775.0 → 1.846.0: every cached analysis is read again once.

### Added

- **New languages:** Elm (`.elm` modules, `Http` requests joined to backend routes), GDScript (`.gd` classes,
  functions, signals, calls), Robot Framework (`.robot` keywords, tests, imports and requests), SystemVerilog
  (modules, functions, instantiations), Solidity (`.sol` contracts, frontend contract calls joined to them), Nix and
  Luau (`require` through a script alias). C++ also reads `.ipp`/`.tpp`, and `.def`/`.inc` where they are included.
- **COBOL, JCL and CICS maps.** Programs, paragraphs, nested programs and `ENTRY` points, `CALL`, `PERFORM`/`GO TO`
  and `COPY` are read; embedded DB2 SQL (`EXEC SQL`, DCLGEN members) reaches its tables; JCL steps start the programs
  they `EXEC`, through procedures, `INCLUDE` members, `JCLLIB` order and `SET` symbols; `SEND MAP`/`RECEIVE MAP` reach
  BMS maps (`SQUADMAP` to `PLAYER01`) and `XCTL` navigates between them.
- **Go functions and calls are read by tree-sitter** instead of line patterns. Named non-struct types (`type Lap int`)
  are classes, imports bind their package clause name and both spellings of a versioned path
  (`example.com/league/v2`), initializer locals, conversions, generic calls and ranges over channels are typed, and
  unused exported functions and types are judged per package.
- **Scala and http4s.** A class and its companion object are one type, implicit classes are extension methods,
  `import Club._` brings members into scope and overloads are picked by argument kind. `HttpRoutes.of` handlers
  and `Router` mounts are API routes — composed, built in for-comprehensions, TSec-secured, with typed path
  parameters — so a screen calling `/api/v2/clubs/{id}` reaches its Scala handler.
- **Tests recognised as tests in more languages:** Python, Go (testify suites, subtests), Java, Kotlin (Kotest), C#,
  PHP (Pest), Scala, Groovy (Spock), Elixir (ExUnit), Swift (XCTest, Swift Testing), Dart (`testWidgets`), Rails,
  bats, and tests beside their source in C, C++, Lua and Fortran. A shared hook (`setUp`, `beforeEach`, a base
  class's hook) names the cases it runs before, so the tests that reach a change are its test cases, not their
  helpers.
- **Express routers mounted in more ways:** by a function or a call, routes on a router handed to a function
  (`mountClubs(app)`) or a held factory router, wrapped mounts with their prefixes and middleware, objects of handlers
  handed on whole. NestJS and Spring controllers serve handlers inherited from a base class, and every gRPC
  `google.api.http` binding, `additional_bindings` included, is a route.
- **Deployment files reference what they use:** Dockerfiles and compose files, GitHub workflows and local actions,
  Terraform file functions and modules, Kustomize, Ansible playbooks and roles and Makefile recipes name the scripts
  and files they start, so impact and blast radius cross them (rows of kind `infra`, no risk verdict).
- **Report blast radius:** a rings diagram, foldable cards, a filter for test files, and the test cases that reach
  each file by name.
- **C++ overloads told apart** by pointer and const parameters, integer width and sign, typedefs, template arguments
  at the call or on the receiver, `std::move`, braced and default arguments, so `Garage::park(Car*)` and
  `Garage::park(const Car&)` keep their own callers. Namespace aliases, using-declarations and operator members are
  read, and `new league::Club(...)` links the constructor of the namespace written.
- **Linking in more languages:** Kotlin, Java, Scala and Groovy default, single-member and `object` star imports and
  full package paths (`com.example.league.Match.start()`); Groovy `def` locals typed by `new Club(...)`; Visual Basic
  property pairs, `#If` arms, base-class members and Module imports; Rust crate `[lib]` names, glob re-exports and
  axum `nest` prefixes across crates; Python `with Garage() as g` and `global`; Java/Kotlin stream chains
  (`squad.stream().map(p -> p.name())` to `Player.name`); Erlang `m:f`; Svelte `$props()` callbacks; C# nested types;
  TypeScript union and object type aliases; Elixir `use`-injected functions. An interface call reaches every declared
  instantiation, and module-level lambdas contribute their calls.
- **Value flow** through Ruby blocks and `yield`, Dart and Swift callable fields and closures, C++ function-pointer
  parameters, PHP `$this->$m()` over a literal list and a dialog's popped answer resuming the awaiting Dart method.
- **Flutter navigation:** the start screen for GoRouter and auto_route, a click handed a callback field runs what the
  parent passes, and Pigeon channels are read.
- **Generated clients join the spec:** calls through a generated client's instances and namespaces
  (`garage.cars.list()`) reach the spec's route; Rust `format!` URLs and Dart helper-built URIs reach theirs.
- **Import cycles judged by risk:** a cycle is critical only if it can fail at load, and the verdict says which
  threshold set decided it.
- **Decorators link to their definition** (`@Cached` on `Squad.load`); Julia notebooks are read, a notebook's
  definitions stay local to it and `%%sql` cells count as data access.
- **Summary data:** `ScreenInfo.invokedBy` lists the entry links into a screen, the summary carries the manifest's
  test folders, and `project-summary.json` keeps each link's `navigational` mark.
- **Workspaces and ignores:** npm, uv and Cargo workspace members resolve packages from the root lock file, a nested
  `.clarifydocignore` applies to its folder, a `deps` folder is vendored, and TypeDoc pages are skipped as generated.
- **More routes and requests joined:** Huma registrars named by the factory they are handed, a serverless HTTP
  API's default route (`ANY /{proxy+}`), a Dio client's base URL composed into its requests, and an axum router
  bound by `let` and nested by name.
- **Overloads chosen by their arguments in more languages:** Swift argument labels (trailing closures counted),
  Scala curried and block calls, Kotlin extension-receiver lambdas, Java chain, arithmetic and `this` arguments,
  C# member-chain arguments and generic methods, C++ construction and template-call locals; a JDK or .NET exception
  fits a `Throwable`/`Exception` overload as a subtype.
- **Ruby Sorbet-typed receivers** and paren-less reads link; Go table-test rows are typed by their struct fields.

### Changed

- **Faster on large repositories:** linker lookups, chain heads, workspace walks and CODEOWNERS rules are computed
  once per run; huge lines and whitespace runs are capped; PHP, C-family, Lua, Terraform, Express, Dart, COBOL and Go
  analysis is quicker, and the MCP server answers `initialize` without loading the parsers.
- **Symbol ids finished:** local functions have their own ids, C++ operators are escaped and a `#private` member keeps
  its name.
- **Route middleware:** `slowDown`, `apicache` and middleware calls are kept, filters classified by whole words.
- **MCP:** a cut answer closes its code fence, a clamped argument says so, and a file filter no longer hides a failing
  cycle. `install` writes no path of your machine into a shared project file: Claude Code hooks that name one go to
  `.claude/settings.local.json` and shared MCP entries start `npx -y clarifydoc`. `install --git-hooks` leaves a
  non-shell hook alone and keeps its mode.
- **Express:** path-scoped `use()` middleware covers only its path, and scoped guards reach routers mounted at
  the root.
- **dompurify 3.5.1** in the report bundle fixes an advisory.

### Fixed

- **False links to library namesakes:** a class constructed from or imported out of a library, a type written
  through a library package or a Go library type no longer links a project `Match` or `Club` of that name, and a
  generic parameter (`T` in `Garage<T>`) no longer links a class named `T`.
- **Calls stay in scope:** locals, parameters and case bindings are seen only in their block; private and
  package-private members are not reached by unrelated bare calls; callback and destructured parameters link no
  namesake function; nested twins (`Left.Builder`, `Right.Builder`) are reached by the path written; a unique-name
  match stays in the caller's language family and project.
- **JavaScript functions read once:** IIFEs, stored function values and Vue `setup()` functions no longer yield twins
  with doubled links, and `x.call()` rows name the callee.
- **Fewer wrong screen-to-route joins:** no join through a loopback port nothing listens on or into a client-only
  language; routes of a registrar nothing calls and unproven `use` registrations are dropped.
- **Security reads:** guard polarity (`if (!ok)`, `?.`) is read from the syntax tree and a check clears taint only
  when its failing branch leaves; a git ref is never read as an option, and impact and diff markdown escape
  analyzed text.
- **Output files are written atomically,** so a killed run leaves no half-written report.
- **Fewer false links through overloads and namesakes:** a private overload is no candidate outside its class, a
  local or untyped name hides a class of its name, a library package path guesses no project namesake, and an
  overload the caller cannot see is never linked. C++ namespaces, inline namespaces, attribute macros, alignment
  specifiers and split class heads are read right; PHP `use function` and `use const`, Python nested classes and
  packages, C# namespace lookups and Rust trait impls for library types resolve by scope.
- **Fewer wrong data rows:** Ruby `delete` counts only on association proxies, SQL comments and `INSERT OVERWRITE`
  are read right, and a private address nothing here listens on stays external.
- CODEOWNERS `dir/*` owns only direct children; a C++ comment in a parameter list stays out of the type; Pascal
  aliases are read; layer violations see every layer of a file and folder roles read repository folders, not route
  segments; imports of a generated file that was not read no longer look unused; a call link is listed once; regexes
  are hardened against pathological input.

## 1.3.0 — 2026-11-27

Extractor 1.723.0 → 1.775.0: every cached analysis is read again once.

### Added

- **Symbol ids that tell namesakes apart.** A nested or function-local class and its members carry their owner path
  (`Match.java::Left.Builder.build`), overloaded methods their parameter types (`Squad.Pick(int,string)`), C++ nested
  types the same dotted path (`Left.Builder.build`, the label stays `Left::Builder`) and Rust inline-module functions
  their module path (`pitch.run`, `tests.helper`). Class-graph and entity-graph nodes follow, so two nested `Builder`s
  are two nodes. A name typed without the path, without parameters or with `::` still finds every match.
- **Property reads** for TS/JS, Java, Kotlin, C#, Python and PHP (`fieldReads`, `clarifydoc_trace
  direction=readers`), and **field writes and thrown types** for C#, Python, PHP, Go, Ruby, Rust, C++, Dart, Swift,
  Scala, Objective-C and Elixir (throws only where the language has them).
- **Apex and Salesforce markup:** an Apex plugin with SOQL/DML data access and SObject entities; Lightning web
  components, Aura components and applications and Visualforce pages join their Apex controllers, and fired events
  reach their handlers.
- **Tcl:** procs, classes, calls and `source` edges.
- **Rust uniffi:** Kotlin and Swift callers join the Rust crate their bindings come from.
- **More links from the screen to the data:** a request whose URL is one of several values
  (`editing ? "/clubs/update" : "/clubs/add"`) reaches every route it names, AMBIGUOUS; gateways built by factories,
  default-exported dispatch maps, callback props into context providers, `let` URL builders over an environment
  origin, scheme-hole URLs and fetch options held in a constant; DynamoDB calls through a project wrapper; bulk writes
  through an inherited service; a table a deployment declares is a data-model node.
- **Linking:** long receiver chains, Go explicit type arguments, Ruby setters, operators and indexes as calls, Scala
  parameterless defs called by a read, R package-qualified, replacement, infix, R6 and S4 calls, Rust `use` paths into
  inline modules, and an overload chosen by a typed local argument.
- **Sequences** (`clarifydoc_sequence`) draw calls in run order with repeats, `await` and `try` sections.
- **Security rules** for Rust, Dart, Scala and Swift.
- **C and C++:** more macro shapes read by the ANTLR front ends (list macros, macros before attributes, casts and
  initializers, GNU nested functions inside an `#ifdef`), so fewer files fall back to the line patterns.
- **MCP:** did-you-mean answers for file paths, generated files ranked last, and `Type::method` accepted wherever a
  symbol is.
- **Manifests and config files saved as UTF-16** are read.

### Changed

- **Agent hooks:** the search hook stays silent on searches of logs, notes, temp files, installed packages and builds,
  and when the map matches only part of the term.
- **Faster and lighter:** syntax trees are read once into flat arrays, ANTLR decisions for Go, Rust, C and C++ settle
  from tokens, link-run lookups are memoized, idle workers stop once files are read and JSON is written in slices —
  peak memory on a cold run is about a fifth lower on large repositories.

### Fixed

- False links: an overload the arguments rule out is never linked; package imports bind no project namesake; a local
  or parameter hides a same-named class in C#; a Python function-level import binds in its function; a Go external
  test package shares no names with its subject; a qualified type binds only through its own qualifier.
- A `this.constructor` URL no longer aborts the analysis; secret findings skip prose and dotted values.

## 1.2.0 — 2026-11-23

Extractor 1.709.0 → 1.723.0: every cached analysis is read again once.

### Added

- **Writes and throws.** TS/JS, Java and Kotlin functions record the fields they assign and the exception types they
  throw, resolved to project classes (`fieldWrites`, `thrownTypes`); `clarifydoc_trace direction=writers` answers who
  assigns a field or throws a class, and `clarifydoc_explain` has a "Writes and throws" part.
- **Taint for Go, Ruby and Rust.** Request input from Gin, Echo, Fiber and `net/http` handlers (including bodies bound
  into a struct), Rails controllers and Sinatra routes (heredoc interpolation too), and axum, actix-web and rocket
  extractors is followed to SQL, command, path, URL and redirect sinks.
- **Vulnerable functions reached.** With `--osv`, an advisory that names its vulnerable functions (Go) says whether a
  route or entry point reaches them, with the shortest call path.
- **Render mode.** Pages state `ssr`, `ssg`, `isr` or `csr` where Next.js, SvelteKit or Nuxt settings say so; shown by
  `clarifydoc_screens`.
- **Config files the code opens.** A file opened by a literal path (Java/Kotlin `File`/`Path`, Python `open`/`Path`,
  JS/TS `fs` and `path.join`) is joined to the analysed file (`configFiles`); Spring `Environment.getProperty` joins a
  config key like `@Value`.
- **Jupyter notebooks** (`.ipynb`): a Python kernel's code cells are read as one Python file, and a notebook is an
  entry point.
- **Spring AOP advice** reaches every project method its pointcut matches.
- **Deployment:** well-known Terraform registry modules (SQS, SNS, DynamoDB, RDS, Lambda) build nodes and edges; a
  broker or cache URL in an environment value joins the service it names, judged by that service's kind and ports.
- **Test commands** for Scala (`sbt testOnly`), Perl (`prove`), C/C++ (`ctest`), Go testify suites, Elixir umbrella
  apps and SwiftPM test targets; a spec describing a type the file declares counts as testing it.
- **Ignore suggestions:** `analyze --verbose` and `clarifydoc_status` suggest `.clarifydocignore` entries for
  generated and vendored roots that still hold analysed files.
- **Columns on API calls.** Every language's api-call rows carry the column of the call, so editors can underline the
  call itself.
- **`addedFiles` in `impact`** — the files a change adds, apart from the files it could not judge.
- **MCP registry entry:** `server.json` ships in the package.
- **Export `decisionsAbout`:** the documents naming a file, their staleness and its decision markers, as data.

### Changed

- **Impact and blast radius charge the files that name what changed**, not every importer: an edit of a module-level
  name charges only its readers (Python, JS/TS), a decorator added above a function edits that function, a deleted
  file is narrowed by its removed members, a re-exporting file is charged when the change takes a name away, and the
  importer count stays as context. Pure deletions narrow too.
- **More calls link by type:** destructured tuples (TS, C#, Kotlin, Swift), each arm of a conditional initializer
  (JS/TS, Java, Kotlin, C#, PHP, Python, Ruby), union and intersection types, values taken out of `Optional`,
  `Lazy`, `IOptions`, lists and maps, types written through their owner (`Right.Builder`), generated AutoValue,
  Immutables and Lombok classes, Python locals bound to a module, Dart setters and loop variables.
- **Value flow follows named and keyword arguments** (Python, C#, Kotlin, Swift, Ruby, PHP), Ruby and PHP closures,
  C# events through derived types, Go package variables, function-type aliases declared in other files (Dart, Swift,
  C#, C), and C/C++ structs of function pointers.
- **C and C++ macros:** a call to a function-like `#define` makes the calls its body makes, marked "through the
  macro" in Traces; Objective-C reads its `#define`s too.
- **Routes:** a path a router writes below its mount links where one service states it; FastAPI router prefixes from
  a settings class; chained `Router().use(…)` mounts; contract rows join their code twin by method, path and API
  version; an inline-handler route is a definition every symbol tool reads.
- **Faster C++ and Rust reading:** more parser decisions settled from tokens; test-framework macros no longer make a
  C++ file fall back. Docker is probed for LSP while linking, and not at all when no language has a server.
- **Performance findings** are listed widest reach first; C# `.Result` / `.Wait()` and Swift blocking calls inside
  async code are flagged by the receiver's declared type.

### Fixed

- A forward declaration no longer hides a C/C++ struct's body; a namesake C++ class outside the include closure no
  longer takes a caller's calls.
- An include written with its extension resolves to the file of exactly that name.
- One malformed LSP record is skipped instead of dropping the whole merge.

## 1.1.1 — 2026-11-19

Extractor 1.708.0 → 1.709.0: every cached analysis is read again once.

### Fixed

- A folder `.clarifydocignore` (or `.clarifydoc/ignore`) names is now out of every reader, not only the source
  walk: its compose files, Dockerfiles, Kubernetes manifests, Terraform, CloudFormation and GitOps releases no longer
  become containers in the deployment map, and its CI pipelines, config files, package manifests and Markdown are no
  longer read. A checked-out copy of another project beside yours stops showing up in the architecture diagram.

## 1.1.0 — 2026-11-19

Extractor 1.674.0 → 1.708.0: every cached analysis is read again once.

### Added

- **`clarifydoc rules init`** drafts architecture `rules` from today's folder dependencies (each folder stays below
  its dependents, each cycle group stays out of its cycle), shows the diff, and with `--write` merges them and writes
  the baseline SARIF that `analyze --baseline` takes, so only new drift fails.
- **`clarifydoc install --remove`** undoes every entry `install` wrote (MCP servers, hooks, skills, git hooks, the
  guidance section, plugin files) in place, and refuses a damaged marker. `mcp --print-config --pin` prints an
  `npx -y clarifydoc@<version>` entry pinned to this version.
- **Dead code with a confidence.** Each unused export carries `confidence` and `reasons`; `analyze --min-confidence`
  and `clarifydoc_health`'s `minConfidence` filter them. A Procfile process, a compose or Dockerfile command and a CI
  or Makefile run line keep the files they start alive.
- **MCP over HTTP:** `mcp --http` serves several local agents (sessions with expiry, an event stream for
  `list_changed`, `--token-file`); stdio accepts Content-Length framing.
- **New MCP answers:** `clarifydoc_rename_plan` (a read-only rename plan with exact spans that refuses on uncertain
  links); `clarifydoc_data_model` lists tables and ORM entities first and an API contract's schemas as their own
  group; every tool names the command that fixes a missing or unreadable analysis; `clarifydoc_extract` returns a
  large class's member signatures instead of failing; `clarifydoc_impact` matches hunks on the old side and has
  `--brief`; status shows how far the analysis is behind the commit.
- **New facts in the output** (all optional fields): a config key and the code that reads it (`configKeys`: Spring
  `@Value` / `@ConfigurationProperties` → `application*.yml`, a tfvars key → its `variable`, a `${ENV}` placeholder in
  `envVars`); the column an API call filters on; `summary-head.json`, the headline view beside the summary; an
  entity's `origin` when an API contract declares it; contract and internal flags on routes.
- **Edges for what a framework registers by scanning:** MediatR, Mediator, MassTransit and NServiceBus handlers
  from the call that scans their assembly, and Android activities, services, receivers and providers from
  `AndroidManifest.xml`, so they no longer show "no callers".

### Changed

- **Many more calls link by type (extractor 1.675.0–1.708.0).** Receivers typed through aliases, loops,
  narrowing, destructuring, chains, struct literals, enum bodies and `this`/`super`; Go package-level values,
  function-literal parameters, promoted fields and embedded interfaces; Java/Kotlin/C# generic bounds
  (`<T extends Car>`); Java/Kotlin operator lambdas over `Mono`, `Flux`, `CompletableFuture`, `Optional` and
  `Stream` (and their results), `join`/`get`/`block`/`await`, Kotlin `let`/`also`; Dart locals from a bare call;
  Python star-import chains and class attributes; Perl method and package-qualified calls; calls through a nested
  type's owner path (`Right.Builder.build()`).
- **A function value is followed to the call that runs it** (the value-flow solver, facts for twelve languages):
  callbacks, handler maps, lambdas held in fields and lists, props handed down, and store actions.
- **More of the screen → route → table chain:** Vue, Pinia, Vuex, Angular and React state and watchers across
  components; Go, Express and Rails route guards and middleware; URL builders over module receivers; plain `.php`
  pages; Node RPC handler objects (bound methods, type assertions, held objects); client bases and service config
  for Python, Go, PHP and Ruby.
- **Wrong links removed.** A rebound or shadowed name keeps no stale type; an import binds only what its path names
  (PHP namespaces, Rust `crate::`, C includes with a directory, TS default exports); a C# explicit interface member
  answers only an interface-typed call; a Go pointer-receiver method is no fan-out target for a type nobody
  addresses; a contract schema never covers a table of the same name.
- **Fewer false "unreachable file" findings** in JS/TS (computed imports, Vue `<script src>`, run lines,
  `bin/`, migrations, code-generator outputs, workspace subpaths) and for serverless handlers.
- Extension-less scripts are analyzed by their `#!` line. Non-ASCII SQL table names are read. LSIF positions are
  converted to UTF-16 columns.

### Fixed

- Two ReDoS paths (glob extglobs, ERB option parsing) and the code-scanning alerts on regex escaping are closed.
- The MCP session cap evicts a session with no open event stream first.

### Dependencies

- commander 15.1, web-tree-sitter 0.27.2, tsdown 0.23.7, vitest 5.1.

## 0.13.0 — 2026-11-11

Extractor 1.623.0 → 1.674.0: every cached analysis is read again once.

### Changed

- **Wrong facts corrected (extractor 1.626.0–1.674.0).**
  - A name guess never overrides a receiver the linker has typed: from a local, a parameter, a field (`club.league.x()`)
    or a module binding.
  - A call through a path (`PlayerService.instance.add(…)`, `club.league.relegate`) is named by every name back to its
    head, in Ruby, Dart, Swift and Scala, so the receiver is typed from the head instead of the caller's namesake.
  - API-contract schemas, SQL tables, Prisma and Core Data models are never call targets.
  - A route reaches what its handler reaches, never everything the function registering it touches (a `main` that also
    runs migrations).
  - Go Echo routes take the first handler argument (the rest is middleware), and wrapped handlers are unwrapped.
  - A dotted import of a package is never matched to a project file by its last segment.
  - Two runs over the same bytes write the same links: each language reads its own binding tables.
  - Spring `@RequestMapping` without `method` serves every verb. A request wrapper never takes a namesake from another
    sub-project.
  - A route path named by a constant nothing states keeps the hole (`RouteInfo.pathUnresolved`) instead of a guessed URL.
  - A file's own function wins over an import of its name; an inherited lookup takes the base's own member.
  - A child's emit, callback-prop call or dialog close returns only to the parent the walk came in by; a parent that
    calls the child through its ref counts as that parent.
  - A map call leading back to itself no longer overflows the stack and fails the analysis.
  - A test suite carries only its own calls and typed locals, not its nested cases'.

- **Wrong facts corrected (extractor 1.624.0).**
  - A call on what a project factory returns (a composable, hook or store factory) now lands on the member it names, or
    on nothing; it no longer lands on the factory itself. This includes an Array method on a returned value.
  - Production code no longer links into test or story files through component events, prop callbacks, queues or
    interface fan-out.
  - A write that can only turn a query's `enabled` flag off no longer counts as triggering the query.
  - A subclass overriding its REST client's `url` getter gets its own URLs, not the base class's.
  - A route moved onto a Rails concern's action calls the including controller's hook, not the concern's placeholder.
  - Mailer views and static error pages no longer count as clicks.
- **Wrong facts corrected (extractor 1.625.0).**
  - A URL segment that is one of several values (a ternary, a typed union) linked only the first value's route, as
    EXTRACTED; it now links each route a value reaches, AMBIGUOUS. Calls held by several descriptors are AMBIGUOUS too.
  - C++ `league::Table::make()` keeps its namespace: a `rally::Table` elsewhere no longer wins.
  - Kotlin takes the class of the caller's own package before a nearer namesake of another package.
  - A Go local declared from a call no longer takes the type of the parameter it shadows.
  - A Rails view helper named by a route's `as:` reaches that route, not a route whose path spells the helper.
  - Python `subscribe(TOPIC)` no longer reports the name `TOPIC` as the topic.

### Added

- **Reads that reach more of the chain (extractor 1.624.0):**
  - Angular: `EventEmitter.next()` reaches the parent like `.emit()`. A Subject's `.next()` reaches the subscriber in the
    same class. Calls on `signal()`/`input()` values are typed. Functions held in a class's descriptor literals link.
  - Vue: `setup()` returns used through `this`, callbacks handed to composables, hook-result parameter defaults, inline
    template writes to query keys, `useDebounceFn`/`useThrottleFn` handlers, `refetch()`/`fetchNextPage()` on query
    results, `emit(CONSTANT)`, `v-bind` listener objects, `<component :is>` maps and `$emit(btn.event)`.
  - Store factories: Pinia-style `createStore({ actions })` and Vuex modules built by a project factory get one function
    per action, and `dispatch('module/action')` lands on it.
  - REST base classes: an override calling `super.create()` (and `update`, `delete`, `save`) keeps the inherited request
    under the subclass's URL.
  - React: a callback prop handed on under another name reaches its `mapDispatchToProps` creator.
  - Backends:
    - a local typed only by its initializer's return type keeps its held calls;
    - Python `dict[K, type[Base]]` registries type what they build;
    - Go xorm structs with a `TableName()` override name their table;
    - Go routes built by `+` keep a placeholder segment;
    - ASP.NET Identity `UserManager`/`RoleManager`/`SignInManager` calls are data access.
  - Rails: Administrate controllers' inherited CRUD routes reach the model's table. `send(name)` over a guarded constant
    symbol list links each listed method.
- **More reads (extractor 1.625.0):**
  - Route names: Rails `as:`, Adonis `.as()` (routes, groups, resources) and ASP.NET `Name =`; redirects resolve by name
    (`redirect_to x_path`, `redirect()->route('x')`, `toRoute('x')`, `RedirectToRoute("x")`).
  - Topics held in constants, imported names and arrays for MQTT in JS/TS, Python, Go, Java/Kotlin and C#; paho's list form.
  - Terraform `module` blocks followed through variables, locals and outputs; a Lambda's `QUEUE_URL = aws_sqs_queue.x.url`
    sends its publish and consume to that queue.
  - C++ direct initialisation (`Rank::Iterator it(2);`) is a constructor call; Kotlin same-package files in other
    folders link; a function-local class links inside its function beside a top-level namesake.
  - Vue: a dynamic emit joins the events its own tag states; a member destructured from a composable result binds where
    it is handed on; a callback whose one call is `emit` reaches the parent; index writes to a query key; named
    functions wrapped by `useDebounceFn`/`debounce`/`useCallback` and kin.
  - Rails: an admin override calling `super` and devise_token_auth's mounted actions reach their model; an `@x ||= @y`
    alias and a model-constant assignment type the variable.
  - Astro: the head call of a `{list().map(…)}` block with markup.
- **Data reached through more code (extractor 1.626.0–1.674.0):**
  - A URL hole over a field typed by a string enum or union names each value's route, AMBIGUOUS.
  - A factory's result is typed by what it returns (`const { clubs } = useLeague()`; `clubs.getAll()`).
  - Repository methods outside the verb list reach the model they query; a query helper handed a model (`count(Club)`)
    reaches that table at each call.
  - Rails: `devise_for` draws the routes the model's Devise modules enable; a concern's writes bind per including model
    and per call site; instance variables are typed by what assigns them.
  - Go: xorm conditions carry route parameters to columns; a field typed through a package import is that package's
    type; Huma input fields are route parameters.
  - C#: property accessors and chained constructors carry their calls; `IQueryable` helpers are reads.
  - Dart: extension members take the extended type as receiver; a top-level getter types the calls made through it.
  - Python: a module installed into `sys.modules` stands for the module it replaces.
  - Rust: a project's own request wrapper is followed to each path it is handed; generated language bridges link.
- **Front ends followed further (extractor 1.626.0–1.674.0):**
  - A link through a route path table (`paths.app.club.getHref(id)`) reaches its screen.
  - Callbacks written in place (a dialog result's `then`, an `onX` option) are functions of their own.
  - A write to a reactive cell runs the watchers on it, so a click that only sets state reaches the request a watcher
    makes.
  - A URL value read off a store record, a helper or a composable member keyed by a prop keeps the prop as its origin.
  - Every parent binding a child is linked (it was the first eight); functions handed to a child under any prop, from a
    mixin or bound again by a middle component are followed; plain-JS destructured parameters and renamed prop callbacks
    join.
  - A Vuex action or store chosen by a prop reaches each action a user binds; Vue declared props and emits are read,
    and a listener is not a prop; components registered by an install loop are found.
  - `fetch(await carsUrl("/x"))` is a request; a getter URL edited by `.replace` is evaluated; module loaders
    (`() => import("./club")`) and wasm crates' bindings link.
  - TanStack Table option callbacks run from the table's methods; Astro `<script src>` and `<link href>` are imports.
- **More routes, messages and deployments (extractor 1.640.0–1.674.0):**
  - Express handlers built by a factory (`createUploadHandler({ … })`) and routes a helper is handed the path of.
  - Raw `node:http` route modules dispatched from another file, with regex paths, constants and route tables.
  - Next.js `middleware.ts` / `proxy.ts` `config.matcher` guards the routes it covers when the middleware checks the
    caller.
  - Request wrappers are looked up through imports; injected fetch implementations and leading-slash joiners are read.
  - A dotted enum member no import reaches is filled from the one value table of that name in the sub-project.
  - Dapr pub/sub through the Go, Python, Java and JS SDKs; CloudFormation and SAM templates as deployment topology.
  - Message destinations are keyed by broker and address, so a topic and a queue of one name on two brokers stay apart;
    an unresolved destination is its own node at its source location.
  - Spring beans gated by `@Profile` or `@Conditional*` yield to an unconditional one; `AutoConfiguration.imports` lists
    count as config mentions.
  - C++ overloads are chosen by argument kinds, ranking an exact match over a promotion over a conversion, and explicit
    specializations by their template arguments.
- **MCP server and install:**
  - A symbol, file or route with no callers says what could hide one, with numbers; a failed `trace to=` names where it
    broke off.
  - `clarifydoc_impact` reads a change made in a linked git worktree (`worktree=`, or `CLARIFYDOC_WORKTREE`).
  - Under `--tools core` or a named list, a hint naming an unlisted tool reads as `clarifydoc ask <tool> …`.
  - `clarifydoc_status` reports p50/p90 tool latency.
  - `install` adds a `post-rewrite` git hook: one refresh per rebase.
  - The library exports `usageGate`, `stateNode` and `nodeKey` for walks over stored symbol links.

### Performance

- Every run leaves a manifest, so the first `--incremental` run after a full one is warm.
- The walks of one run share their directory listings; per-file output is written by idle workers after the reads; a
  body's call patterns are compiled once; each test body is read once.

## 0.12.1 — 2026-11-06

### Fixed

- **`npx clarifydoc install` writes an entry that starts.** Run through npx, `install` wrote a bare `clarifydoc`
  command, which only exists after a global install; the MCP entry, the hooks and the shell form a subagent is told
  now start it as `npx -y clarifydoc` (`cmd /c npx -y clarifydoc` on Windows).

### Changed

- **CI installs the CLI from npm.** The GitHub Action installs the npm version matching its own ref, and builds
  from its checkout only when that version is not published. The GitLab template installs `clarifydoc@latest`, or
  the version in `CLARIFYDOC_VERSION`; `CLARIFYDOC_REF` is gone.
- The package carries `ci/` (the CI runner and its comment writers), so any CI can run `ci/run.sh` from it.
- Releases are published from the release workflow with provenance (npm trusted publishing).

## 0.12.0 — 2026-11-06

First release on npm: `npm install -g clarifydoc`, or `npx clarifydoc`.

### Added

- **MCP tools for the CLI commands that print an answer:** `clarifydoc_sequence` (`seq` — what a route or function
  does, in order, as a Mermaid sequence diagram), `clarifydoc_diff` (`diff --base` — the API surface against a git
  ref, each change breaking or risky; the ref is analyzed once and kept under the analysis directory, and refused
  under `--no-auto-analyze`), `clarifydoc_export` (`export` — one document or diagram; no `format` lists them) and
  `clarifydoc_facts` (`facts` — facts under stable IDs, or a check of the IDs a text cites).
- `clarifydoc_status lint=true` adds `clarifydoc lint`'s contradictions; `clarifydoc_analyze report=true` writes
  `report.html`.
- MCP resources `clarifydoc://analysis/schema` (`clarifydoc schema`) and `clarifydoc://project/detect`
  (`clarifydoc detect --json`).

### Changed

- **The package carries its grammars.** Every tree-sitter grammar the analyzer loads ships as WASM in
  `dist/grammars/`, and the grammar packages moved to devDependencies: installing `clarifydoc` pulls four pure-JS
  packages, runs no install script and needs no git, compiler or Docker. The package holds `dist/` (without source
  maps) and `docker/` only.
- The MCP `tools/list` budget is 15,000 bytes (was 14,000) for the four tools above.

## 0.11.0 — 2026-11-06

### Removed

- The benchmark scoring helpers are no longer exported from the package (`scoreSet`, `rankOf`,
  `meanReciprocalRank`, `scoreTokens`, `estimateTokens`, `mean`, `poolSetScores`, `scoreSampledLinks`,
  `computeCorpusMetrics`, `linkRecords`, `diffCorpusLinks`, `isJoinableTarget`, `startsWithHole` and their
  types). They were never part of the analyzer.

### Added

- **`clarifydoc lint <outputDir> [--json]`** checks an analysis against its own invariants: links and exports
  naming what their file does not define, lines past a file's end, two routes under one dedupe key, API links to a
  missing route or call, edges to missing entities, files and sub-projects that are not there. Exit 1 on a finding.
- **Declared project references** (`SubProject.references`): `<ProjectReference>`, Gradle `project(':x')` /
  `projects.x` and a Maven dependency on a sibling module. When one name is defined in several sub-projects, the
  one the caller's project references wins; `projectDependencies` carries them as `declared` evidence or edges.
- **`compile_commands.json`:** includes follow each translation unit's `-iquote`/`-I`/`-isystem` order, and `-D`/`-U`
  macros pick the live arm of `#ifdef`/`#if defined()`; a changed flag reparses the file on `--incremental`.
- **Element types from declarations:** a loop or callback over a field or a call (`for c in self.clubs`,
  `this.repo.all().forEach(…)`, `foreach (var c in await repo.AllAsync())`, Go `range` over another file's result)
  takes the element of the declared type (`localTypes[].element`, manifest `collectionElementOf`); TS
  `first<T>(xs: T[]): T`, Python tuple unpacking from a member call and `isinstance(x, (A, B))` narrowing.
- **Type-parameter bounds** as receiver types (TS `<T extends Club>`, Python `TypeVar(bound=)` and PEP 695).
- **Kotlin:** `x !is T` early-return smart casts, `operator fun get` indexers, each lambda's own `it`, and a class's
  member before a same-named free function inside the class.
- **Routes:** Hono chains on one expression, Laravel `Route::prefix()->get()` and `apiPrefix` for any API file,
  `Facades\Route`, WebFlux `RequestPredicates` `.or`/`.and`/`path`, FastEndpoints groups and `RoutePrefix`, Razor
  Pages named handlers (`?handler=Delete`), Next.js method branches without `else`, SvelteKit `?/action` calls,
  Nitro WebSocket handlers and mode suffixes.
- **Screens:** React Router `Object.entries(defs).map(…)` routes, Express inline handlers linked to the view they
  render (`RouteInfo.handlerEndLine`), Blazor component tags and inline lambda handlers, Astro `Astro.redirect`.
- **Clients and data:** Python `session.add_all`, `grequests`; dbt models by `dbt_project.yml` with `schema.yml`
  columns; Rust `ureq`/`surf`; Java AsyncHttpClient; Ktor `defaultRequest` bases and `request {}` verbs; resty
  chains over several lines; MQTT `on('message')` consumers and `+`/`#` topic filters.
- **Swift:** nested types named by path (`League::Table`), loops over properties and call results, accessors on the
  regex reading; Objective-C `[[X alloc] init]` links to the class; Dart `$` names and barrel exports; Elixir
  `except:` and list-form `defdelegate`; Rust inline modules; Lua one-line bodies; Python import-to-distribution
  names in the package inventory.
- **Caret assertions beside the source:** a comment line whose `^^^` marks a span under a source line states the
  fact expected there (`def`, `call -> file::symbol`, `route`, `api-call … -> route`, `table name read|write`), in
  the language's own line-comment prefix. `clarifydoc lint <dir> --carets` checks every analyzed file (exit 1 on a
  failed or unmatched assertion); `--carets <file>` prints the file with a caret line per fact.
- **npm workspace references:** `workspace:`, `file:`, `link:` and `portal:` dependencies are declared project
  references between sub-projects (one sub-project publishing the name, else none).
- **Clients and buses:** RestSharp takes the verb from `request.Method` or the helper that sends it; AsyncHttpClient
  `new RequestBuilder("PUT").setUrl(…)`; MQTT publishes and subscriptions with `+`/`#` filters in Python (paho,
  aiomqtt), Java/Kotlin (Paho, HiveMQ), Go (paho) and C# (MQTTnet).
- **Python/Django:** a viewset whose model comes only from `get_queryset` writes that model; a nested serializer
  field runs the child serializer's method fields.
- **Ruby:** a chain with arguments mid-way (`team.players.find_by(id: 1).injure!`) reaches the model;
  `Striker = Class.new(Base) do … end` is a class; a `let(:klass) { Class.new(Base) }` types `klass.new` in the
  group's examples; CommonMarker renderer subclasses' node methods are reached from `render`.
- **Routes and screens:** Werkzeug converters with arguments (`<regex("[0-9]+"):id>`) and Express patterns holding
  a `/` are one parameter; a WebFlux handler typed as an interface reaches its one implementation; Laravel jobs
  resolve by namespace; Adonis `.where()` matchers type the parameter and Lucid models are entities; Astro markup
  `{expressions}`, `getStaticPaths` and content collections (`getCollection`) are read.
- **JS/TS:** a class declared inside a function is reported and wins over a top-level namesake; block-scoped
  bindings decide per call site (`boundAt`); `Club & { … }` types as `Club`; an anonymous default export
  (`export default withAuth(async …)`) is a function `default`, the handler of its pages/api route.
- **Vue/Vuex:** actions merged with `Object.assign`; arrows inside a `v-bind` object; a scoped slot bound to a whole
  props object (`#default="props"` → `props.save()`); a `v-for` item's callback from the component's literal array;
  a noise-named key of an imported object map (`ACTIONS.map(…)`) links through the map only.
- **Go:** interface methods carry their declared container result, so a loop over `repo.All()` is typed; a
  parameter shadowed in an inner block by a stated type is typed there; a file read by the patterns after a syntax
  error keeps its method values; `go test` commands filter per package and run testify suite methods as subtests.
- **Native:** Swift accessors carry their declared type; Rust functions of two inline modules are named by module
  path; Delphi `with Dm do Clubs.Open` goes through the subject; Dart `await for` over a `Stream<T>` call; Prism
  `AutoWireViewModel` and CommunityToolkit `[ObservableProperty]`; a Zig doctest reaches the function it names;
  doc comments for Elixir `@doc`/`@moduledoc`, Perl POD, Lisp, Fortran, AutoHotkey, AutoIt and batch.

- **A header is read by its project's language:** in a sub-project with C sources and no C++ ones, a `.h` is read by
  C's grammar first and C++'s only when C refuses it (`readingVariant` on the language manifest, decided from the
  project's file mix before any worker starts; `FileAnalysis.frontEnd.variant`). An incremental run re-reads a
  header when its project's mix flips.
- **The C reader parses more of what compilers accept:** line splices (`\`-newline) and form feeds outside
  directives, strings and comments (C++ too); statement macros without `;` before `}`, `case` or `default`, and
  macro calls taking operators or declarations as arguments (`check_int(a, ==, b)`); bare macros alone in a block;
  X-macro lists a file defines; macros joined to macros as strings (`= VERSION_PREFIX VERSION_SUFFIX;`); MSVC
  calling conventions and `__declspec(…)` around return types and function pointers (`HRESULT (WINAPI *p)(…)`,
  `FAR *`); attribute macros before a declared name; a label ending a block; `deprecated` as a name; a function
  returning a struct whose body precedes its name. A file that still fails is read again with its `asm`
  statements blanked.
- **The C++ reader parses more of what compilers accept:** `override`/`final` used as names; a macro standing for a
  type or a scope (`MACRO(E)::value`, `using A = const MACRO(T) *;`); non-type template parameters compared
  (`conditional_t<N < 256, A, B>`), `>=` after a closed template, `decltype(auto)` after a requires clause, any
  constant expression as a `static_assert` message; lambdas among template arguments; macros standing for
  `try`/`catch`/`if` (`CATCH_TRY { } CATCH_ALL { }`, `IF_CONSTEXPR(c) { } else { }`), recorded as calls to the
  macro; a bare macro ending a block or following a macro call; GNU `asm` with qualifiers and operands, also inside
  a macro's arguments; a macro template parameter with a default; a capitalized name in a declaration's parentheses
  read as a value when a literal is among the arguments. Files these refused before now fall back to the patterns
  far less often.
- **C and C++ function-like macros are call targets** (`FileAnalysis.macros`): a call of `for_each_club(c, l) { … }`,
  `MAX(a, b)` or any other function-like `#define` links to the `#define` in the file itself or in a header it
  includes (up to four levels, nearest first), when no function of that name is in scope. Two headers defining it at
  the same level link nothing; a macro the file later `#undef`s stays its own; macros never join by name across the
  project and never count as functions for dead code, complexity or health.
- **C/C++ reader measurement scripts** in `scripts/`: refusal rate and speed per reader, the first error of each
  refused file, a forward/reverse order comparison and a bisect for order-dependent readings; and a test that reads
  the C and C++ inputs in both orders in fresh processes.
- **SCIP indexes as indexers write them today** (`lsp-update --scip`): typed ranges (`single_line_range`,
  `multi_line_range`), each document's position encoding (UTF-8/16/32), several `--scip` files (one per indexer),
  symbol roles (a test or generated definition never answers production code; a forward declaration yields to a
  definition), and a streaming reader that holds one document at a time.
- **Ruby members a macro declares:** `attr_*`, `cattr_*`/`mattr_*`, `class_attribute`, `delegate`, `def_delegator(s)`,
  `alias_method`/`alias`, `define_method` and association readers (`has_many`, `has_one`, `belongs_to`, typed by the
  associated model) are members a call resolves to; a paren-less step reads the reader (`parenlessMemberReads`).
- **Java calling Kotlin:** a facade class (`ClubsKt.rank`, `@file:JvmName`), `INSTANCE`, `Companion` and property
  accessors (`getName`/`setPoints`/`isActive`) reach the Kotlin declaration.
- **Element types:** a `for…of` variable and an array method's callback parameter (JS/TS), a `for`/comprehension
  target (Python) are typed from the collection's stated type.
- **C++ base clauses:** every base, with access keywords, `virtual` and template arguments; C3 member lookup.
- **C# explicit interface implementations** (`void IScout.Report()`, `FunctionInfo.explicitInterface`) answer calls
  through that interface; `new global::League.Match()` links; Go `go.work` `replace` maps to a package root.

- **Laravel:** routes on an aliased or fully qualified `Route` facade; `Route::controller(X::class)->group(…)` actions
  on that controller; a dispatched job (`SettleFee::dispatch()`, `dispatch(new X)`, `Bus::dispatch`) reaches its
  `handle()` when one class has that name.
- **JVM:** WebFlux `RouterFunctions.route(GET("/x"), handler::all)` with predicates and `andNest`, Kotlin `router {}` /
  `coRouter {}` DSLs, a method reference on a typed receiver as `Type#method`, Scala JAX-RS resources, and every
  topic of `@KafkaListener(topics = {…})`.
- **.NET:** FastEndpoints endpoints, Razor Pages routes on their PageModel handlers, `[AcceptVerbs(…, Route=…)]`, a
  fully qualified `…HttpHeadAttribute`; Blazor `@code` requests on an injected `HttpClient`; XAML view models from a
  `DataContext` element or `d:DesignInstance`, and commands built over a method (`new RelayCommand(Keep)`) reaching it
  (`PropertyInfo.commandHandler`).
- **Calls in markup expressions:** Vue `{{ label(x) }}`, bound attributes, `v-if`/`v-show`/`v-for`; Svelte `{fmt(n)}`,
  blocks and attribute values.
- **Navigation calls:** Next.js `redirect`/`permanentRedirect`, `location.assign`/`replace`, `history.pushState`, Ionic
  `navCtrl.navigate*`.
- **Flutter:** `MaterialApp` route tables as screens and `pushNamed`/`Get.toNamed` as navigation; `widget.x` in a
  `State<T>`, getters (`PropertyInfo.accessor`), mixins and generic constructors typing calls; retrofit `@RestApi`
  clients.

- **Route prefixes that were dropped:** Hono `app.route('/clubs', clubs)` and `basePath`, Rocket `.mount("/api/v1",
  routes![…])`, actix scopes, `.configure(cfg)` and a scope-less `.service(web::resource(…))`, axum `.nest` across
  files, FastAPI `app.mount("/api", sub_app)`, Laravel 11 `withRouting(apiPrefix: …)`.
- **Python routes registered by a call:** Flask `add_url_rule` (keyword, positional, `as_view()`), FastAPI
  `add_api_route`, websocket decorators and registrations (as the `GET` upgrade); Django `path("x/", views.f)` sits
  on the function in its module; DRF `@api_view([...])` and Django's verb decorators give the route's methods.
- **Nuxt/Nitro server routes** (`server/api/**/[id].put.ts`, `server/routes/`), joined by `$fetch`/`useFetch`;
  **SvelteKit form actions** (`POST /clubs?/rename`, joined to `<form action="?/rename">`); **AdonisJS** routes,
  groups, resources and middleware, Lucid finders as data; **Fastify `addHook` and koa `compose` guards**.
- **EJS views** (`<%- include(…) %>`, forms and links), read like `.hbs`; **Astro** pages under `src/pages/` as
  screens, endpoints' exported `GET`/`POST` as routes, frontmatter and `<script>` read as TypeScript.
- **Router screens:** a pages barrel leads to the page that declares it; several routed pages in one file are one
  screen each.

- **Functions passed down as Vue props or options** (`:on-confirm="confirmDeletion"`, `@x` reaching a child's `onX`
  prop, `this.onSubmit()` in an options-API child): the child's call of the prop reaches the parent's function
  (`FileAnalysis.functionProps`); only an invocation counts.
- **An event bus** (mitt / tiny-emitter, `emitter.emit('x')` → `emitter.on('x', handler)`): the bus is the
  imported module's export, the event a literal or a module constant; never across apps mounted from different
  entries (`FileAnalysis.busEvents`).
- **Vuex actions spread in from another file, or written as methods** of an object handed to a store factory.
- **devise_token_auth's mount** (`mount_devise_token_auth_for … at:, controllers:, skip:`) expands into the gem's
  documented route table, each route on the override controller named, else the gem's.
- **A request on an imported HTTP client instance** (`clubAPI.post('auth/sign_in')` where the module it comes
  from exports `axios.create({ baseURL })`): an api-call with that client's base, confirmed across the import.
- **Angular compound template handlers keep every call** (`InteractiveElementInfo.calls`); an output bound to a
  method of a typed field (`(dismissed)="store.dismiss"`) reaches it.
- **A function destructured from a composable's result** (`const { save } = usePage()`, through `return
  { ...crud }` spreads) reaches the function it returns (`FunctionInfo.returnedSpreads`).
- **Python: a generic repository bound by its caller** (a method returning a wrapper, a free function's result,
  a lambda), **a class-based view's dependencies** run for each of its routes, **Django custom managers**, a
  manager held in a local, `request.user.save()`, and a viewset's `queryset = Model.objects`.

- **Vuex: store factories, the caller's own store, local and computed actions.** A module a project factory builds
  (`createStore({ name, API: ClubAPI })` whose actions come from helpers like `updateRecord(types, API)`) has the
  factory's actions, each reaching the method it calls on the class passed in (`FileAnalysis.storeShapes`); a
  dispatch resolves in the root store of the app whose mount reaches the caller, before refusing two; an action's
  bare `dispatch('x')` resolves in its own module first (`{ root: true }` aside); a computed name — template, `+`,
  ternary, literal fallback or default, a map of literals — yields each candidate (INFERRED).
- **A request descriptor's URL.** A helper returning `{ url: … }` read as `helper(id).url` (directly or through a
  local), and a helper indexing a literal table (`endPoints('profileUpdate').url`), give that URL
  (`FunctionInfo.requestDescriptor`, `returnsEntryOf`); a URL built in the caller and handed to a request wrapper
  is passed on.
- **Every function emitting an event reaches the parent's handler** (`EventInfo.sites`), not only the first.
- **Vue `provide`/`inject` of a function** (`FileAnalysis.contextValues`): the injected function's call reaches the
  provided one — the one provider in the sub-project, or the nearest that renders the injecting component.
- **Angular modal and dialog results.** `ref.closed`/`dismissed`/`result`/`afterClosed()` on what `.open(X)`
  returned: X's methods closing it reach the opener.
- **A local typed by a ternary of two API types** links a call both reach through one inherited method once per
  type, each with its own URL.

- **Browser test suites reach the pages they open.** `page.goto("/projects/1")`, `cy.visit(…)` and `browser.url(…)`
  in a test file are navigations (`FileAnalysis.browserNavigations`), joined to the screens the client router serves
  at that path (`ProjectAnalysis.testNavigations`); a test opening a page reaches the screen, the components and
  composables it uses and the file that mounts the app (`FileAnalysis.appMount`, `ProjectAnalysis.pageParts`) —
  never another routed page, never past a component more than 20 UI files share. Whether a file is tested
  (`clarifydoc_file`) names the test and the page.
- **A mocked module is not tested by the test that mocks it.** `vi.mock`/`jest.mock` with a literal path
  (`FileAnalysis.mockedModules`, partial mocks aside): the test's import of that file and its calls into it no
  longer count.
- **A Go file the default build leaves out** (`//go:build windows`, `_windows.go`) is compiled into no test run
  (`FileAnalysis.excludedFromDefaultBuild`): no importer or reach counts for it; tests are taken to run on Linux.
- **A Rails query chain calls the model's class methods.** `Club.where(…).by_rank` resolves class-side first —
  scopes, extended modules, a concern's `ClassMethods` — then as before.

- **Django REST Framework runs what it dispatches.** A ViewSet route reaches the hooks DRF's own action calls
  (`get_queryset`, `get_object`, `perform_create`, `get_serializer`, …) on the project's nearest override;
  `serializer.is_valid()` reaches the serializer's `validate_<field>` (fields it declares or `Meta.fields`
  lists, one-value signature), `validate` and its fields' `validators=[…]`; `serializer.save()` reaches
  `create`, or `update` when it was built with an instance. A test URL held in a class constant
  (`self.client.get(self.ENDPOINT)`) is a request at that path.
- **Code test setup runs counts as tested.** A manifest's `testSetupRuns` names the files a test run executes
  while setting up (`ProjectAnalysis.testSetupRuns`); for Django under pytest-django or `manage.py test`, every
  `AppConfig.ready()` and, unless migrations are switched off, every app migration. `clarifydoc_file` says so.
- **Go tests' in-process requests are API calls.** `httptest.NewRequest(http.MethodGet, "/api/v1/clubs/"+id, nil)`
  served through `ServeHTTP` — directly or through a helper taking the method and path — joins its route, so a
  test reaches the handler; a request only built for a context is not one.
- **A route handler named through the registering function's receiver** (`c.Status` inside
  `func (c *Migrator) RegisterRoutes`) resolves as a call written there would.
- **Ruby concern class methods.** `class_methods do … end` is the concern's `ClassMethods` module, and a class
  including the concern gets them as its own (`Conversation.sort_on_created_at`); `ClassInfo.includerExtends`.
- **Ruby typed calls in every function.** Top-level `def`s and spec blocks get the typed-local and job-enqueue
  passes class methods get (`perform_bulk`, `.set(wait:)` included); a helper `def` in a spec group takes the
  group's types.

- **A test reaches what it starts by name or by request.** Django's `call_command("close_season")` links to that
  command's `Command.handle` (one `management/commands/<name>.py` answering, the caller's sub-project first); an
  RSpec `described_class` is the class the `describe` names, and `let`/`subject` bound to `described_class.new(…)`
  are typed by it; a request spec's `get "/api/v1/clubs"` is an API call joined to its route, and a test that
  requests a route reaches its handler — unless the route is guarded and the test says its caller is turned away.
  Whether a file is tested (`clarifydoc_file`) rests on these as on any other call.
- **Classes a JVM framework loads by name stay alive.** Camel `RouteBuilder` subclasses, JAX-WS `@WebService`
  classes, Anvil `@Contributes*` classes and the classes a ProGuard/R8 `-keep` rule names are never reported as
  unreachable.
- **A shallow clone's history is read.** Churn, co-change and authorship come from the commits past the cut; the cut
  commit itself, whose diff is the whole tree, counts for nothing.
- **The report payload carries entry points** (kind, name, file, sub-project), so the viewer can tell a CLI, a
  worker or an extension from a library.

- **`clarifydoc_context_docs file=` says why without a decision record.** After the decision records and markers,
  two lanes read locally with no model: comments that state a reason ("because", "so that", "to avoid", "since"
  as a clause — never "since v2.3"), each the whole comment block anchored to the function it sits above or in;
  and the paragraph of a commit body that states one (the file's last 30 commits, renames followed; subject, date,
  pull request number). Both are labelled as stated reasons, not decisions. `function=` narrows them to one
  function — the commits through `git log -L` over its lines. Licence headers, commented-out code, generated
  files and dependency-bump commits are not read; a shallow clone or a folder without git says so.

- **Which test ran a function, measured.** A coverage report that keeps the test dimension — per-test lcov (two or
  more `TN:` names), coverage.py's JSON written with `--show-contexts`, or its `.coverage` data file recorded with
  `--cov-context=test` — now records per function the tests that ran its lines (`testCoverage.files[].functions[].tests`,
  indices into `testCoverage.tests`, at most 12 with `testCount`). A context is joined to the test function it names
  (`tests/test_club.py::TestClub::test_sign`, `tests.test_club.TestClub.test_sign`) and kept as written otherwise.
  `impact` lists these tests first, labelled measured, and puts them in the run command; `clarifydoc_file`'s tests
  section names them with their report. A report without contexts says once that it is aggregate-only.
  `coverage.json` and `.coverage` are among the paths tried. The `.coverage` file is read through `node:sqlite`
  (Node 22.13 or later; earlier, the report is listed as not read, with the reason) and gives reach only, no
  percentage.
- **C and C++: fewer files left to the patterns, again.** Of six C repositories 0–11% of `.c` files keep the
  patterns' reading (was 1–11%; one 8% → 5%, one 2% → 0%) and 0–8% of headers (was 3–16%); of seven C++ repositories
  0–10% of files (was 0–16%).
  - A header C++'s grammar refuses is read by C's when no C++ is in it: a C project's headers (`char *restrict p`,
    `int class;`, `typedef void *(fn)(void *)`).
  - C reads lowercase macros by where they stand — a type (`list_elm(T) link;`), an attribute after a declarator or a
    prototype (`x[] attribute_hidden;`, `f(int n) internal_function;`, `*key __stored_key`), invocations at file scope
    before a declaration or the file's end (`heap_gen(…)`, `weak_alias (a, b)`) —, enum bodies listed by macros,
    `asm` strings joined to macros, a bare macro as a member or opening a body, `int (WINAPI *fn)(…)`,
    `__builtin_available(…)` and MSVC `__try`/`__except`/`__finally`. A function type's parameter is no longer taken
    for a type (`typedef int fn(int argc, char **argv)` made `argv[0] = x;` a declaration).
  - C++ reads brace initializers holding a call (`Club club{make(1)};` — and `QSet<X> m{};` is no longer a function),
    function-like macros the file defines in any case, parenthesized declarators as parameters, init-capture packs,
    lambdas with `mutable` and no parameters, `using Base::operator()...;`, `::template` in a base, `decltype(x){…}`,
    conditionals and logical operators in template arguments, what an expression continues a template-id with
    (`size_v<T> / 2`, `name_v<T> << x`, `count_v<T, U> + 1`), a statement macro without `;` before a declaration, and
    MSVC SEH blocks. A block comment a `#define` line opens no longer reads as code.
- **C and C++: a file's reading no longer depends on the machine or the files read before it.** The full-context
  pass's budget is counted in lookahead tokens instead of milliseconds, and the `if (init; condition)` decision is
  settled from tokens: prediction through a state another file had cached could read an `if` condition as an init
  statement. Read in forward and reverse order, every file of thirteen C and C++ repositories reads the same.
- **C++20 and C++23 are read by the parser.** Concepts, requires clauses, template lambdas, `<=>`, `consteval`,
  `if consteval`, `using enum`, modules and raw strings no longer send a file back to the patterns: of three C++20
  repositories 3–16% of files keep their reading (was 10–47%). A definition with a trailing return type
  (`auto kick() -> bool { … }`) is a function again — the parser's reading had missed every one — a call inside
  template arguments (`make_seq<laps()>`) is read, and `Club() = default;` is no longer a function.
- **C and C++: fewer files left to the patterns.** Of six real C repositories 1–11% of files now keep the patterns'
  reading (was 5–22%), of four C++ ones 0–1% (was 1–11%). The parsers now read calling conventions (`BOOL WINAPI f(`),
  macros joined to strings (`"Server: " VERSION CRLF`), macros alone on a line (`PARSER_BEGIN`, `BEGIN_NAMESPACE`),
  macros defining a function (`MATCH_TEST(x) { … }`, `YY_DECL {`), statement macros without `;`, empty and qualified
  macro arguments, C++17 fold expressions and Qt's `SIGNAL(moved(Club *))`. A parse that full-context prediction
  cannot finish within a budget keeps the patterns' reading instead of taking seconds.
- **C++ is read by a parser.** C++'s functions and calls come from its ANTLR4 grammar under the `antlr` feature, with
  the per-file fallback (`no-antlr:cpp` keeps the patterns), headers included. Without the build's headers, a first
  pass reads which names are types, which `<` opens template arguments and which parentheses are casts. Template calls
  (`make_shared<Club>(…)`, `obj.template get<T>()`) are now read, a declaration such as `Car spare(4)` is no longer a
  call, class members defined inline (`~Club() {}`) and in a class local to a function are functions of their own, and
  macros the patterns read as calls stay calls: test macros (`TEST(Cache, Hit) { … }`), Qt's `SIGNAL(…)`/`SLOT(…)`,
  statement macros.
- **C is read by a parser.** C's functions and calls come from its ANTLR4 grammar under the `antlr` feature, with the
  per-file fallback (`no-antlr:c` keeps the patterns). Without the headers or `gcc -E`, the names a file uses as types
  are read off its tokens first, then the file is parsed. Loop macros (`for_each_item(i, list) { … }`) and test
  macros (`TEST("x") { … }`) are no longer read as functions of their own: they are calls of the function around
  them, which owns the calls in their body, and calls to them no longer link to a function that does not exist. Code
  under `#if 0` makes no calls; calls in a macro's arguments and in a `#define` inside a function count; a function
  whose header each platform writes under `#if`/`#else` is one function.
- **Rust is read by a parser.** Rust's functions and calls come from its ANTLR4 grammar too, under the same `antlr`
  feature and per-file fallback (`no-antlr:rust` keeps the patterns). A method chain rustfmt wraps over lines keeps
  its receiver (`garage⏎.open_bay()` is `garage.open_bay`, `Builder::new()⏎.build()` is `Builder.new().build`),
  so the call resolves through declared types instead of by bare name, however long the chain; a macro's arguments
  are parsed as code where they are expressions (and read off their tokens where not); functions inside item macros (`cfg_if!`, `cfg_server! { … }`) and `macro_rules!` templates are read as the
  expansion would read them. Match-arm patterns (`Vote(v) =>`) and function-typed fields are no longer calls.
- **Haskell is read by tree-sitter.** Haskell's functions and calls come from tree-sitter-haskell under the
  `tree-sitter` feature, with the per-file fallback (`no-tree-sitter:haskell` keeps the patterns). Haskell applies a
  function without parentheses (`query db sql`), which the patterns could only read as `f (x)`: applications,
  qualified names (`T.pack`) and names used infix (`` x `orElse` y ``) are now read, a signature and all its
  equations are one function, and a `where` definition's calls are its owner's; types in signatures
  (`IO (Maybe Club)`) are no longer calls. A function defined without a signature is read too, a signature under
  `#if` starts its function, and instance and type-class methods are read under their type's name (`Club.toJSON`,
  `Ranked.rank`), so they never catch a call of the bare method name.
- **Objective-C is read by tree-sitter.** Objective-C's functions and calls come from tree-sitter-objc under the
  `tree-sitter` feature, with the per-file fallback (`no-tree-sitter:objc` keeps the patterns; files with macro forms
  the grammar refuses, such as `typedef NS_ENUM(…)`, keep them). The patterns read a message send only on a plain
  name; sends on a property path (`[self.api post:…]`), on a construction (`[[Club alloc] initWithName:…]`, typed as
  `Club`), on another send's result and nested in arguments are now read, as are C functions and called block
  properties (`self.onRefresh(YES)`); `@selector(…)`, `@available(…)` and casts are no longer calls.
- **Scala is read by tree-sitter.** Scala's functions and calls come from tree-sitter-scala (v0.26.3, pinned to the
  upstream release; npm's 0.24.0 fails on a fifth of Play and Scala 3 files) under the `tree-sitter` feature, with the
  per-file fallback (`no-tree-sitter:scala` keeps the patterns). Each `def` ends at its body's end; a method on a call's
  result or a construction is named as the chain from it (`repo.find(id).map`, `new LeagueTable(s).recompute`); an
  anonymous instance's methods (`new Handler { def run() = … }`) keep their calls and lend them to the function
  building it; a constructor pattern (`case Goal(minute) =>`) calls its extractor; declarations and `val (a, b) =`
  are no longer calls.
- **Elixir is read by tree-sitter.** Elixir's functions and calls come from tree-sitter-elixir under the `tree-sitter`
  feature, with the per-file fallback (`no-tree-sitter:elixir` keeps the patterns). Calls of names ending in `!` or `?`
  (`Repo.get!(Player, id)`, `Repo.insert!`, `Accounts.valid?`) and remote calls without parentheses are read, each
  `def` clause ends at its `end`, a head's guard and default arguments are the function's, and a template's calls
  (`phx-click={show_modal("x")}`, an attribute's `#{format_date(@at)}`) are still read from `~H` markup; `~w(…)`
  words, names quoted in strings and SQL inside strings are no longer calls. Grammar packages in the npm tarball and
  the Docker image now keep their licence files.
- **Dart named constructors stay with their type.** A named or factory constructor (`SquadEvent.selectPlayer`) is
  marked `isConstructor` and is no longer a candidate for a call through a value of the same name
  (`coach.selectPlayer()`), which it captured whenever that name was otherwise unique. The patterns now read
  `const factory X.y(…) = _Y;` redirecting factories and class names holding `$` (`_$UserImpl`), as generated code
  writes them.
- **Dart is read by tree-sitter.** Dart's functions and calls come from tree-sitter-dart (Dart 3, pinned to an upstream
  commit) under the `tree-sitter` feature, with the per-file fallback (`no-tree-sitter:dart` keeps the patterns).
  Functions whose parameters hold function types, functions without a return type, local functions and every
  constructor are read; a constructor's initializer list is its own (`: super(key: key)`, `: _repo = Repo()`); a
  method on a call's result or a `const` construction is named as the chain from it (`Navigator.of(context).push`,
  `Pipeline.addMiddleware`); object patterns (`case Error<T>():`), `assert` and declarations are no longer calls.
- **Swift is read by tree-sitter.** Swift's functions and calls come from tree-sitter-swift under a new `tree-sitter`
  feature, on by default with the same per-file fallback (`no-tree-sitter:swift` keeps the patterns). A nested
  function owns its calls; an `init` the pattern missed (`override init`, a generic one) is read; a call after `!` or
  `try`/`await`, a method on a call's result (`session.request(url).validate()`), a generic type's construction and a
  call inside string interpolation are named; `#expect(…)`, `#if` conditions, attributes (`@Sendable (…)`), case
  patterns (`.success(let x)`) and subscripts are no longer calls. `npm run setup` builds the grammar's wasm.
- **Rust trait and impl links.** A method a trait declares and another crate implements resolves to that
  implementation (`ClubShow.with_query` → `MatchPath.with_query` through `impl<T: Route> WithQuery for T`), and a
  trait's default method to the trait. An `impl` block in another crate adds methods to the type without becoming its
  declaration, so `Fixtures::new()` still resolves to the crate that declares `Fixtures`. `#[derive(…)]` traits count as
  implemented. A method on a typed chain (`Season::named().close()`, `w.Header().Set`) is kept and typed step by step
  instead of being dropped as noise.
- **Go and Lua are read by a parser.** The functions and calls of Go and Lua files come from their ANTLR4 grammars
  (antlr4ng) instead of line patterns: exact function extents (a Lua function ends at its `end`), calls written over
  several lines or without parentheses (`require "x"`, `db.Get[User](ctx)`), and nothing read from comments, strings
  or type conversions. Routes, data access and every other extractor still read the lines. A file the grammar cannot
  read keeps the pattern reading, and each file's `frontEnd` says which reading it got. `--feature no-antlr` (or
  `CLARIFYDOC_FEATURES=no-antlr`; `no-antlr:go` for one language) switches back to the patterns, which stay in place;
  `scripts/ab-features.mjs` compares the two on a tree. On large Go codebases the parse adds a few percent to the run.
- **A package that installs anywhere.** `npm run pack:standalone` builds the npm tarball with its
  dependencies bundled — grammars as WASM only, no install scripts — so `npm install clarifydoc` will
  compile nothing and need no Docker; `npm run smoke:tarball` installs it into an empty directory and
  checks every grammar and the MCP server. A release workflow packs and smoke-tests on a `v*` tag and
  publishes that tarball after a person approves.
- **Expo Router screens.** In a project that depends on `expo-router`, every component file under `app/` is a
  screen at its path (`(group)` folders and `index` dropped, `[id]` → `:id`). `_layout` and `+not-found`
  are not routes. `name+api.ts` serves `/name` once per exported HTTP-method handler.
- **File-based routes in a sub-folder.** Next.js, Nuxt, SvelteKit and Expo routes are read relative to the
  file's own sub-project, under that sub-project's frameworks. An app in `apps/web/` or `mobile/` used to
  get no routes at all, and a Next.js app beside an Expo app no longer switches Expo routing off.
- **Raw SQL handed to a driver names its table.** `pool.query("SELECT … FROM todos")`, `db.prepare(…)`,
  pg-promise, Knex `raw` and Prisma `$queryRaw` record a read or write of the table the statement names, on
  any receiver. These calls used to be missed unless the receiver was called `db`, and even then the
  table went unrecorded. A chain split over lines (`db\n  .prepare(…)`) is now read as well.
- **SQL in repository annotations names its table.** Spring Data and Room `@Query` (JPQL or native, across
  `+` concatenation and text blocks), `@NativeQuery`, JDBI `@SqlQuery`/`@SqlUpdate` and MyBatis
  `@Select`/`@Insert`/… record a read or write on the annotated method. Room's SQL-less
  `@Insert`/`@Update`/`@Delete`/`@Upsert` write the entity their parameter takes. JPQL's `FROM Order o`
  now reads `Order` as the entity rather than the keyword.
- **`useSWR('/api/user', fetcher)` is a GET of `/api/user`.** SWR hands its key to a fetcher that takes the
  URL as a parameter, so the URL is only visible in the hook — the call now links to its route.
  (A react-query key is a cache label and stays one.) postgres.js `sql.unsafe("…")` reads as raw SQL.
- **Django's own guards.** `@login_required`, `@permission_required(…)`, `@user_passes_test`,
  `@staff_member_required` and DRF's `@permission_classes([…])` on a function view, and `LoginRequiredMixin`
  / `PermissionRequiredMixin` / `UserPassesTestMixin` or a `method_decorator(login_required)` on a
  class-based view, become the route's `auth`. Only DRF `permission_classes` attributes were read before.
- **Data access in an inline route handler belongs to its route.** `app.get("/x", async (req, res) => …)`
  has no function to attribute a query to; it now goes to the route, so the route — and every screen
  that calls it — reaches the table.
- The MCP server rejects arguments a tool does not take, and enum values that match nothing, naming the
  nearest valid spelling (`paths` → did you mean `path`?). Both used to be read as "no filter", so a
  misspelt filter returned every row. Lenient spellings that already worked (`"20"` for a number, `API`
  for `api`, a comma list for an array) still do.
- The MCP server no longer analyzes a folder unasked when it is the home directory, a filesystem root, or —
  started without a path — a directory with no project marker above it. It says why and how to point it
  at the project; `clarifydoc_analyze` still works there.
- **Report: one search box across the report.** Routes by URL, screens, tables and files, opened in the tab
  that shows them; `/` focuses it from anywhere.
- **Report: why an architecture edge exists.** Clicking a C4 edge lists the file pairs behind it, grouped
  by the calling file — at every level, with its HTTP calls beside them where it is one.
- **Report: churn × complexity.** With git history, the Complexity tab plots every file by commits and
  total complexity; the top quarter for both — changed often and complex — is marked as the place to
  refactor first, and a dot opens its file's row.
- **Report: knowledge risk.** With git history and more than one author, Insights lists the files only one
  person has ever changed, ranked by the routes and entities they carry (migrations left out), and who is
  sole owner of how much.
- Report graphs open no smaller than a scale at which their labels can be read; Fit still shows all.
- `isTestFile(path, language)` and `getLanguageForFile(path)` are exported, so a consumer of a stored
  analysis tells test files from production ones by the analyzer's own per-language rules.
- `clarifydoc report --editor-scheme <scheme>`: file links in the report open in that editor (`cursor`,
  `windsurf`, `vscodium`, …) instead of VS Code.
- `LICENSE` (MIT), `SECURITY.md` — how to report a vulnerability, and exactly what network access the CLI
  makes — and this changelog.
- **ASP.NET conventional routing.** The route table a startup registers — `MapControllerRoute`,
  `MapDefaultControllerRoute`, `MapAreaControllerRoute`, MVC 5 `routes.MapRoute` (with its `defaults`) and
  Web API 2 `MapHttpRoute` — now routes the controllers no attribute routes: every public action becomes a
  row at `/{Controller}/{Action}`, under its `[Area]` or `Areas/X/` folder, keeping an optional `{id}` when
  the action takes one. Web API 2 actions answer the verb their name starts with. An MVC action with only
  `[HttpPost]` used to come out as `POST /`, and the unattributed GET form beside it not at all. A
  method-level `[Route("x")]` with no verb attribute is now a route (any verb). Without a registered
  pattern nothing is invented. A base controller's public actions are served under every controller
  deriving from it (`/Orders/List` from `CrudController.List`), and an override of a virtual action is
  an action of its own.
- **PHP includes.** `require`/`include` (and `_once`) of a path the file spells statically —
  `__DIR__ . '/lib/db.php'`, `dirname(__FILE__)`, a plain `'inc/header.php'` — are imports, and the
  functions an included file defines resolve from bare calls. Bare function calls and `new X` were not
  recorded as calls at all before, so legacy PHP had almost no call graph.
- **Go locals typed by the calls that make them.** `repo := store.NewRepo()` and `u, err := repo.Find(id)`
  type `repo` and `u` by the declared (first) result of the function or method called, so `u.Save()`
  resolves on `User` instead of by a unique method name. A function reached through an imported package
  or module (`store.NewRepo()`, Python `module.make()`) now types a call chain in every language.
- **`main.swift` runs.** Its top-level statements are the program's `<setup>`, with their typed locals; and
  a type written on one line (`class UserRepo { func save() -> Int { … } }`) keeps its methods. In every
  script-style regex language, `<setup>` now carries the typed locals of the top-level code.
- **Nested classes.** A class declared inside another — a Java `static class Builder`, a JUnit `@Nested`
  class, a Kotlin `class Inner`, a C# nested handler or record, a Python nested class with methods — is a
  class of its own with its methods. They used to be dropped entirely, methods and calls included. (A
  Python nested class without methods, like Django's `class Meta`, is configuration and stays out; a
  Kotlin `object` / companion is still folded into its class.) TypeScript `namespace` blocks are read the
  same way.
- **pytest fixtures.** A test's parameter is the fixture of that name — in its own module, else the
  nearest `conftest.py` — so `def test_save(user): user.save()` links to the method of the class the
  fixture returns (its annotation, `Iterator[T]` included, or the one class it returns or yields).
- **PHP namespaced functions.** `use function App\money;`, `\App\money()` and a bare `money()` inside
  `namespace App` resolve to the function declared in that namespace (then the global one, as PHP does),
  with no `require` needed — Composer's `files` autoload. `new App\Invoice()` links to its constructor.
- **Python C3 method resolution.** For `class D(B, C)` a member is looked up in C3 order, so
  `D().hello()` reaches `C.hello` before `A.hello`, as Python does.
- **Kotlin `typealias`.** A call on a value typed by an alias (`typealias Users = UserRepository`)
  resolves on the class it names.
- Web API 2 `[RoutePrefix("api/orders")]` is the controller's template; its routes used to come out at `/`.
- **React Native platform files.** `./Button` resolves to `Button.ios.tsx` / `Button.android.tsx` /
  `.native` / `.web` when no plain file exists, and dead-code analysis keeps every platform variant of a
  module alive instead of reporting them unreachable.

- **Dispatch maps another file declares:** `import { ACTIONS }` then `ACTIONS.save(club)` / `ACTIONS[kind](club)`
  links to the map's functions (a computed key to each, INFERRED); a key a file's own map holds is kept though its
  name is a noise word (`ACTIONS.send`). Vuex actions spread inline into a module or defined through a helper
  (`defineActions({ … })`) join their dispatches; a URL table a module exports as its default is read through the
  importer's name for it.
- **Template wiring (Vue, Angular):** `onX` callbacks in a script's options objects (`modal.open(ConfirmBox,
  { onConfirm: saveClub })`) and in `v-bind="{ onClick: … }"`; a `v-for` variable typed by the list's stated element
  type; a scoped-slot function joined to the function the child's `<slot>` offers (`slotFunctions`); an Angular
  getter with a stated return type is a typed property.
- **Django REST framework writes the library performs:** an inherited `create`/`update`/`destroy` of a ModelViewSet
  or generic view writes the model its `queryset` names, `ModelSerializer.save()` writes `Meta.model`, and
  `serializer.data` runs the serializer's method fields and `to_representation`. Reverse relation managers are read
  on more verbs; Django test setup counts only the apps `INSTALLED_APPS` lists.
- **Ruby:** a block parameter is typed by the association or query it iterates (`team.players.each { |p| … }`);
  instances of an anonymous `Class.new(Base)` resolve through `Base`.
- **C# `using static` and namespace aliases, a Java static import of a nested type's member, Kotlin `this@Label`,
  infix calls and callable references** (`this::save`, `::saveClub`, as `passes`).
- **Scala 3 extension methods, Elixir multi-clause functions as one function, PHP class constants read through a
  class (`Rules::GOAL`, type usage `constant`), Delphi `with` bodies** (`CallInfo.withSubjects`).
- **C and C++:** function tables and designated initializers (`.on_goal = handle_goal`) and Qt `connect` slots as
  `passes`; two classes of one name in different namespaces of one file; `Away::Club::create()`; a header's
  `using` directives apply to its includers.
- **Go:** an Echo group joins a sub-path as Echo does (`g.GET("s")` under `/users` is `/userss`; Gin and Fiber
  insert the slash); a ServeMux pattern with a host serves its path; method values on the regex reading.
- **Tests as evidence:** a browser test reaches the layout route above the page it visits; a Nuxt app's `app.vue` /
  default layout is its mount; a mocked module hides everything below it from that test; `clarifydoc_explain` lists
  the tests a coverage run saw execute a function; parallel `.coverage.*` data files are read; Zig and D test
  commands.
- **`clarifydoc_file` on a folder** summarizes each file's test verdict; its decisions section shows comment and
  commit reasons; doc comments for thirteen more languages and above decorators spread over several rows.

- **HTTP clients:** Ktor `HttpClient` calls, RestSharp `RestRequest`, Flurl URL chains, Go resty, a bare `got(url)`,
  Swift `URLSession` with a `URLRequest`, Ruby `Net::HTTP.get(URI(…))`; a `Faraday.new(url:)` connection is a
  registered client; Go `http.Get(baseURL + "/x")` reads a package `const` URL; `axios.create({ baseURL:
  process.env.X + '/api' })` keeps both its env origin and its path.
- **Data:** SQLAlchemy session verbs name the model they are handed (`session.add(club)` writes Club), Flask-SQLAlchemy
  implicit table names, `cls.query` in a classmethod; Spark SQL (`spark.sql`, `saveAsTable`, `# MAGIC %sql` cells);
  database column names from TypeORM `@Column({ name })`, Drizzle builders and Prisma `@map`/`@@map(name:)`;
  Supabase generated types as entities; dbt models as tables built from their `ref`/`source` inputs; PL/SQL packages
  (`.pkb`/`.pks`) with their procedures; EF Core `FromSqlRaw` tables; T-SQL `DELETE a FROM t a`.
- **Buses:** NServiceBus `Send`/`Publish`, AWS SDK for Go SQS/SNS, a Phoenix socket's `channel "match:*", Module`
  scoping that channel's events; a Dapr subscription served behind Express mounts.
- **Receiver typing:** loop variables, lambda and closure parameters, narrowing (`instanceof`, `is`, `if let`, type
  switches, `isinstance`), caught exceptions and element reads typed from what the code states — Java, Kotlin, C#, Go,
  Rust, Dart, Swift and Python; Kotlin `invoke` and `with`/`apply` receivers, Java `@interface` members, C# indexers;
  Objective-C receivers, properties and `@interface` classes (an Objective-C `.h` is read as Objective-C).
- **SwiftUI:** computed properties (`var body: some View`) are functions, so a view's calls have an owner; Swift return
  types; `extension League.Table`.
- **Mixins and dispatch:** PHP traits on a typed receiver, `static::`, VB `Me.`/`MyClass.`, an interface call reaching
  the overrides below an abstract implementing base; Lua method tables as classes, `obj:method()`, `require` bindings;
  Elixir `defdelegate` and `.exs` top-level calls, Erlang `fun f/1`, R6 `private$f()`, Ruby paren-less command calls.
- **TypeScript and JavaScript:** a function imported by a noise-word name (`find`, `send`) is linked; dynamic imports
  (`(await import('./x')).f()`, destructured and `.then` bindings); `import x = require()`, `/// <reference>`,
  `?raw` imports, namespaces, generator expressions, an unmapped `@/` alias matching one file; generic pass-through
  returns and JSDoc `@returns`; `Object.create`/`util.inherits` inheritance.

### Changed

- **Pattern matching that cannot run away (1.623.0):** the code-scanning findings are closed. Patterns with
  nested repetition that could backtrack exponentially on crafted input (Objective-C method parameters, Rust
  `#[path]` attributes, Lua trailing blank lines) or quadratically (a URL's `${…}` holes, a project root's trailing
  slashes) now run in linear time; names put into a pattern are fully escaped; a template's `&amp;lt;` decodes to
  `&lt;`, not `<`. Generic type arguments are removed however deep they nest (Objective-C, Java/Kotlin functional
  routes), where two levels was the limit.
- **Wrong facts corrected (1.621.0):** a Go call on a function returning a slice, map or channel (`Load().Save()`)
  linked as if one element came back; a plain Vue project's root `app.vue` was taken for a Nuxt app start; a
  RestSharp `PostAsync(request)` was a GET; a Ruby `find_by`/`save`/`where` on a receiver nothing types linked to
  the one project class defining the name (manifest `untypedReceiverMembers`); `new Club()` inside a function that
  declares `Club` linked a top-level namesake; a TS block's untyped `let v` kept the shadowed parameter's type; a
  Kotlin (and any `directoryScope` language) bare call reached a folder-mate of another declared package; Swift
  `extension Foundation.Date` became a project class; a Zig `test "kick"` became a second function `kick`; two
  Delphi platform units the build files cannot tell apart no longer fall to a pick; a Python name a function
  rebinds with `global` is no fixed module value or alias.

- **Wrong facts corrected:** a Kotlin functional `nest` right after a verb call took the verb's path as its prefix;
  Laravel `Route::prefix('v2')->get('/cars')` dropped `v2`; Java/Kotlin imports resolved by directory instead of the
  package a file declares (a namesake in a mirrored folder won); out-of-line C++ methods of same-named classes in two
  namespaces linked to the wrong one; Swift nested types of one leaf name in two outer types were one class; a
  JS/TS call of a parameter linked to a module function of the same name; PL/SQL `END CASE` ended a routine early;
  a RestSharp `GetAsync(request)` added a second, target-less api-call; regex-path exports kept functions a plugin
  dropped afterwards; Razor Pages no longer guess the first named handler at the plain path; Objective-C no longer
  emits an `alloc` row inside an `init` send; a literal `require('./x')` is no call row.
- **tsconfig array `extends`:** a later base's `paths` replace an earlier base's; two bases sharing a parent keep both.
- **C/C++ regex control-flow graphs** take the same `#if 0` / first-branch view as the function reader.

- **An `import()` no longer emits a phantom `default` call.** A tRPC client's `.query()`/`.mutate()` is an api-call,
  not a database call. Swift call names keep their receiver path (`req.parameters.get`).

- **A block parameter with no stated type no longer takes the only definition of a name** (Ruby,
  `FunctionInfo.untypedLocals`), unless it is named exactly for that definition's class.
- **A handler wrapped in a call** (`const getClubs = withAuth(async …)`) is its own function, exported or not; its
  calls no longer also land in `<setup>`.
- **A child tsconfig's `paths` replace its base's**, as TypeScript reads them.
- **Rust `quote!` bodies** (and `quote_spanned!`, `parse_quote!`) are generated code, not calls of the crate.
- **Delphi unit search paths** a platform or configuration conditions are used only when exactly one candidate lies in them.

- **Fixed: a Go structural interface matched any type with methods of the same names and arities.** The match
  now compares parameter and result types as written (unknown types decide nothing), and an unexported method only
  matches within its package.

- **Fixed: ASP.NET route paths.** A `{code:regex(…)}` constraint was cut at its first escape; `[action]` kept an
  `Async` suffix MVC strips.

- **Next.js method sets:** an `OPTIONS` preflight or an `if (method === 'POST') … else` no longer narrows a pages
  route to one method; next-connect chains, handler maps, `withMethods` and `defaultHandler` give their methods;
  a `pages/api` file with no default export, an app-router `_private` folder and an interception segment are no
  routes; a tRPC router at `pages/api/trpc/[trpc].ts` is served at `/api/trpc/…`.
- **Angular `loadChildren`:** the route array a parent lazily loads is no screen of its own.

- **A contract row pairs with the code route serving its own API version** (`/api/v1/…` with the v1 route, not a
  v2 twin); an unpaired row no longer counts twice.
- **Rails: a module is never a routed controller,** and a controller built on a gem's base keeps no guessed
  routes unless the router hands it to the gem's routing DSL (`devise_for … controllers:`).
- **Fixed: a file's requests (MCP) left out of an imported-client call the project pass did not confirm.**

- **Fixed: a call on a constant the project never declares** (`I18n.default_locale`) no longer falls back to a
  project method of the same name in a language that looks capitalized names up as constants.

- **Doc-comment syntax lives on the language manifest** (`LanguagePluginManifest.docComments`), so a tool reading
  it on demand never needs the plugin loaded.
- **Fixed: `self.x()` and `super().x()` searched every class of the file**, linking a method to a sibling class's
  namesake or to itself.
- **Fixed: routes sharing one line and path** (a library CRUD set on its class line) all took requests on the
  first row; the row is now chosen by method too.
- **Fixed: a call on a class name no longer answers with a member of a class nested in it.**

- **C/C++ complexity counts the largest `#if` arm.** Only one arm of `#if … #else` is compiled, so a block counts
  as the arm with the most decisions (was every arm), and `#if 0` none.
- **Cypher export merges on id alone.** A node is `MERGE (n:ClarifyDoc {id})` with its type set after, and parallel
  relationships of one type carry an ordinal key, so loading the export twice gives the same graph.
- **Fixed: `clarifydoc_extract` with a file, and `clarifydoc_explain`'s source.** On a server that had read no
  source yet, quoting a definition with its head threw "plugin is not loaded"; explain lost its Source section
  and called a function nothing calls unknown.
- **Fixed: a TypeScript call whose type argument is `import("./club")`** (`load<typeof import("./club")>()`) was
  misread by the grammar and its call lost; it is read again.
- **Fixed: two `new(…).perform` calls on different classes in one Ruby function** kept only the first.

- **A call through a barrel lands on the definition.** A named re-export (`export { fmt } from "./dates"`,
  Python `from .impl import Service` in a package `__init__`, with or without `as`) is followed to the
  function or class it forwards; the barrel stays the target only when the name comes from outside the
  project.
- A TypeScript/JavaScript field that only a method other than the constructor creates (`init() {
  this.repo = new UserRepo() }`, a lazy `this.db ??= new Db()`) is typed by that construction, so calls on
  it resolve. Constructions that disagree, or a constructor that sets the field from an untyped value,
  still state nothing.
- A relative import in the dependency graph is resolved the way the linker resolves it: `../lib/util` from
  `apps/a/src/main.ts` is `apps/a/lib/util.ts`. A path-suffix scan used to take the first file anywhere
  ending the same way — another app's `lib/util.ts`, or `Dashboard.vue` for `../hooks/useDashboard`.
  Sass, which also searches the build's load paths, falls back to the one sheet whose path ends that way.
- A workspace-package or tsconfig-alias import (rewritten to `packages/ui/src/index`) is an edge to exactly
  that file. Its last segment, `index`, also matched whichever other `index.ts` sat closest, which added
  a false dependency to nearly every importer in a monorepo.
- Dead code: PowerShell cmdlets (`[Cmdlet]`, `PSCmdlet`) and Roslyn source generators, analyzers and code
  fixes are loaded by their host and no longer reported unreachable.
- Kotlin: an annotated class, object or interface whose body opens and closes on one line
  (`@Suppress("unused") class K { fun x() = 1 }`) was misread by the grammar as an expression and lost; a
  `;` before its closing brace now keeps it, members and annotation included.
- `this.save()` / `self.save()` resolves on the enclosing class and its bases first — not on whichever
  class in the file happens to define a `save`.
- Dead code: a Java/Kotlin declaration under `@Suppress("unused")` / `@SuppressWarnings("unused")` is kept
  alive — the author's word that it is reached reflectively.
- Dead code: a `WebApplicationInitializer` (and Spring's dispatcher/security initializer bases) and a
  `@GlideModule` / `AppGlideModule` are loaded by the servlet container or Glide's generated code, and
  are no longer reported unreachable.
- An include path written without `./` (`include 'inc/header.php'`, `source lib/x.sh`) resolves from the
  project root, then beside the including file, then by a path suffix exactly one file has.
- **Next.js App Router paths.** Route groups `(shop)` and parallel-route slots `@modal` are left out of the
  URL, a root `app/page.tsx` / `app/route.ts` serves `/`, `[[...slug]]` is a catch-all and `[[id]]` an
  optional parameter, and `pages/_error` is not a page.
- A table seen only in a query no longer makes the querying file "declare a data entity" in its risk
  verdict.
- `clarifydoc schema` prints every field of the per-file JSON and of `project-summary.json`, required and
  optional, generated from the types so it can no longer fall behind. It used to print a hand-kept list of
  twelve.
- The report template's error messages no longer refer to a build script this package does not have.
