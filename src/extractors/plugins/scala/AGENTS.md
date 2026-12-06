# Scala plugin

Reads `.scala` and `.sc` scripts (`family: "jvm"`, `parsing: "regex"`) through the regex path with a tree-sitter reader for functions and calls; `build.sbt` projects are sub-projects.

## Files and front end

- A regex language: the spec's extractors read the lines, the tree-sitter reader (`meta.treeSitter`, [tree-sitter.ts](tree-sitter.ts), feature `tree-sitter`, switched off by `no-tree-sitter:scala`) supplies functions and calls from the grammar the manifest registers while `parsing` stays `"regex"`. An anonymous instance's methods lend their calls to the function building it. A call through a path is named by every name back to its head (`club.league.relegate`, `PlayerService.instance.add`: `nameCall`'s `paths`, [../shared/callee-names.ts](../shared/callee-names.ts)), so the linker types the receiver from the head.
- ScalaTest ([scalatest.ts](scalatest.ts), read by the tree-sitter front end only): in a class extending a style (`AnyFlatSpec`, `AnyWordSpec`, `AnyFunSuite`, `AnyFunSpec`, `AnyFreeSpec`, `AnyFeatureSpec`, `AnyPropSpec`, `Async…`, `…Like`) in a file that mentions `org.scalatest`, each `"a" should "b" in { }`, `it should …` (the subject is the last `"a" should`/`behavior of`), `"b" in { }`, `test("x") { }`, `it("x") { }` is a function span with `testCase` `case` and the calls of its own block, owned by the class; `before`/`after`/`beforeEach`… blocks are hooks; `when`/`should`/`-`/`describe`/`feature` suites only extend the title path (`A club when › empty should › sign`) and are no function. An `in { }` in any other class is none. Without tree-sitter nothing is marked.
- The tree-sitter grammar is pinned to an upstream commit: npm's `tree-sitter-scala` 0.24.0 fails on a fifth of Play and Scala 3 files and v0.26.3 on 3 of 3,427.
- Blocks end by braces or by indentation ([blocks.ts](blocks.ts), on the shared `brace-code` lexicon).
- `.sc` is shared with SuperCollider: the plugin's `preprocess` refuses those files with `{ skip }`.
- Line-based DI readers ([di.ts](di.ts)) use the shared `code-lines.ts` helpers (`codeOf`, `splitArgs`, `statementsOf`, …).
- Reachability: a declarative spec from `reachability-kit` ([reachability.ts](reachability.ts)).

## Sub-projects, packages and commands

- `build.sbt` is a project marker ([project-markers.ts](project-markers.ts)); `isProjectRoot` skips sbt's `project/` meta-build. The manifest's `declaredProjects` hook makes `lazy val api = (project in file("api"))` a sub-project too, with `dependsOn`/`aggregate` read as `SubProject.references` by val name ([sbt-projects.ts](sbt-projects.ts)).
- sbt contributes a manifest to the maven ecosystem ([package-manifests.ts](package-manifests.ts)); only one plugin may define the ecosystem's matching.
- Where imports name packages (`importsNamePackages`), an import is the files whose `FileAnalysis.packageName` it names, narrowed to those declaring the member it names; a file also sees its own and enclosing packages.
- Test command ([test-command.ts](test-command.ts)): `sbt "testOnly *ClubSpec"` — the class a test name leads with, else the file's name; `build.sbt` gives `sbt compile` / `sbt test` project commands ([project-commands.ts](project-commands.ts)).

## Linking rules and member effects

- Parameterless `def` ([getter-reads.ts](getter-reads.ts)): marked `FunctionInfo.getter` and read as `CallInfo.read: "getter"`, linked only to a getter-marked function. `extension` blocks are `ClassInfo.extension`, a part of the type.
- [member-effects.ts](member-effects.ts) states `FunctionInfo.fieldWrites`/`throws`; an `init` declaration makes an untyped `var visits = 0` known to core, and `throw LeagueError.Missing` names the enum.

## Request schemas, security and routes

- http4s ([http4s.ts](http4s.ts), read in files that mention `org.http4s`): each top-level `case` of an `HttpRoutes.of` / `AuthedRoutes.of` / `ContextRoutes.of` block is a route (`case req @ POST -> Root / "clubs" / IntVar(id) :? Round(r) =>`; `(GET | HEAD)`, an `if` guard and a trailing `as user` are read). A segment is a literal, `IntVar(id)` / any `Extractor(id)` / a bare name as `:id`, `rest @ _*` and `-> _` as a wildcard, a backticked constant as the `val` or parameter default naming it (the first declaration); a query extractor is a param only when the file declares it (`object Round extends OptionalQueryParamDecoderMatcher[Int]("round")`). The body's calls are the route's, and a body that is one call (`showClub(req)`, `ClubHandler.add(req)`) names its handler. A route is owned by the function it sits in (`Class.def`; `Class` for `apply`, `fn:` marker) and `Router("clubs" -> ClubRoutes(x), "admin" -> Guard(c) { adminRoutes })` states one `router-call` per callee its right-hand side names (a nested `Router` under its pair's prefix; a key that is a `val` naming a literal; a single-argument wrapper's plain path `Middleware(templates.app)` or a middleware function's plain name `auth(httpRoutes)`; a method called on a value, `backend.item.get(1)`, is none); a `def … : HttpRoutes[F]` that only hands another on (`new ClubRoutes(x).routes`, `MatchRoutes(x)`) is a relay at no prefix. `http4sRouterResolver` composes them through the shared router-function kit: the callee as written, then with lowercase package or value qualifiers dropped (several of that name: the files whose folder carries the qualifier); an unqualified lowercase name (a local `val` or `def`) resolves in the caller's own file only; several functions of that name resolve to the caller's own file, else its sub-project, else the nearest folder, else none. Routes composed with `<+>` or built from a local `val` are not followed.
- Routes ([routes.ts](routes.ts)), JAX-RS ([jaxrs.ts](jaxrs.ts)), request schemas ([request-schema.ts](request-schema.ts)) and security rules ([security-rules.ts](security-rules.ts)) are read here; a Play route names its handler `Class.method`, so the linker binds it only to that class's method (never, by name alone, to a same-named method of another class — an action the class lacks stays unresolved).

## How core passes read it

- The impact report's test command is `sbt testOnly`.
- `singleTypeImportsShadowPackage` makes the linker read a single-type import the way Java's (an explicit import beats another file's package member): `Club(…)` under `import org.thirdparty.Club`, where no project file declares that class, links no project `Club`, and the import line's reference link is dropped too. A brace import (`{Club => Game}`) is not read; `import a.b.Fixtures.Kickoff` keeps the project `Kickoff` declared in package `a.b` although the object `Fixtures` has no class record. A relative import (`import model.Club` under `package a.b`) is read against the enclosing packages (`a.b.model`), so it keeps the project class.
