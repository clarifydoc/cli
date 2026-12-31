# src/types — Shared type definitions

## analysis.ts

Single source of truth for all analysis types. If you're reading this to understand a field, the type is the definitive reference.

### Core types

- **`Language`** — union of all supported languages. Add new languages here first.
- **`FileAnalysis`** — per-file result. One JSON file produced per source file.
- **`ProjectAnalysis`** — aggregated project-level summary. Written as `project-summary.json`.

> **On-disk vs in-memory.** These types describe the **in-memory** shape (file paths as strings). On disk, `project-summary.json` is *normalized* by [../core/element-registry.ts](../core/element-registry.ts): symbol/graph nodes are interned into an `elements[]` registry, and remaining file references become `page_id` integers (an index into the top-level `files[]` array). `normalizeProject` encodes on write, `denormalizeProject` decodes on read — every consumer reads through the latter, so these types stay the single reference. A new path-bearing field is page-encoded by adding it to `rewritePageRefs`; a new symbol/graph field by extending the elements codec.

### Field groups

| Group | Types |
|-------|-------|
| Structure | `ImportInfo`, `ExportInfo`, `FunctionInfo`, `ClassInfo`, `ParamInfo`, `PropertyInfo` |
| Behavior | `CallInfo`, `RouteInfo`, `DataSourceInfo`, `DataMutationInfo` |
| UI | `SubComponentInfo`, `InteractiveElementInfo`, `EventInfo`, `ScreenInfo`, `ScreenComponentInfo` |
| Graph | `LinkInfo`, `SymbolLink`, `LinkProximity` |
| Advanced | `ComplexityInfo`, `PatternInfo`, `SecurityIssue`, `DuplicateGroup`, `LayerViolation`, `BlastRadiusInfo`, `ResponsibilityProfile`, `RefactorPressureInfo`, `DeadCodeReport` (`UnreachableFile`, `UnusedExport`), `HealthScore`, `Suggestion` |
| Framework | `FrameworkDetection` |
| LSP | `LspStats` |

## plugin.ts

Types for runtime-registered extractor plugins — `CaptureResult` for tree-sitter query results, plus the plugin interfaces. The per-language plugin contract (`LanguagePluginMeta`) is in `language-plugin.ts`; each plugin's facts are in its folder's `AGENTS.md` under [../extractors/plugins/](../extractors/plugins/AGENTS.md).

## plugin-facts.ts

The names of the plugin members the linker reads as plain data (`MANIFEST_FACTS`, `LOADED_FACTS`, `CALL_FACTS`, and `MIXED_FACTS` for the data beside functions), of the functions it calls (`MANIFEST_HOOKS`, `LOADED_HOOKS`, `CALL_HOOKS`, `NESTED_HOOKS`: that a language has one is a flag), the types made from them, `SharedFacts` for what is one value for all languages, `PackageKey`, and `Hooks`, a plugin's type without its data, for the functions. A new member of `language-plugin.ts` that the linker reads or calls gets its name here and its line in one of the two records of [../core/plugin-facts.ts](../core/plugin-facts.ts).

## Conventions

- **Line numbers are 1-based** everywhere in these types. Tree-sitter uses 0-based internally — extractors convert at the boundary.
- **Paths are posix-style** (`/` separators) regardless of platform.
- **Extend `ProjectAnalysis` with optional fields** so old outputs continue to load. All advanced analysis fields (`healthScore`, `patterns`, etc.) are `?` optional.
- **`FileAnalysis.moduleNames`** (Python/JS/TS) is the module-level names with the lines each owns — what `impact` uses to charge only the importers that read an edited constant. `blockNames` (a Python package's `__init__`) is the names its blocks bind, without lines: only the linker reads it.
- **The Rust types in `native/model` and `native/model-output` are generated from these**, for all that the per-file JSON, the summary and the payload hold, for what the linker takes and gives (`core/linker-boundary.ts`) and for `PluginFactsTable`: after a change run `node scripts/generate-model.mjs` (needs no Rust). [generated-model.test.ts](../core/generated-model.test.ts) fails while they are stale; what a type cannot say (a number with a fraction or below 0, a text that is always an analyzed file, a field never written) goes into `scripts/lib/model-layout.mjs`.
- **`CallInfo.kind`** has exactly 4 values — don't add new ones without updating `classifyCalls()` in [../extractors/shared/call-graph.ts](../extractors/shared/call-graph.ts).
- **Never break existing fields.** Rename via deprecation: add the new field, keep the old one as a computed alias, plan removal later.
- **`ImportInfo.declaredIn`** is the named namespace a C++ using-declaration (`using detail::rank;`) sits in: the declaration makes the name a member of it, which core reads for a qualified call (`reexportedFunction`). Absent for a directive, an include and every other import.
- **`RouteInfo.localTypes`** is the locals one route's own body binds, as `FunctionInfo.localTypes` states them (an http4s case's `res <- club.add(c)`), read per route; a row with no type is a name the case binds that nothing types. The overload pass types a route-body call's variable arguments by it before the enclosing function's flat list.
- **`FileAnalysis.templateParameterNames`** is every type-parameter name a C++ template head of the file declares, wherever it sits (`template <class Source>`); the overload pass registers a class nested in another by its simple name only where no file declares that name so.
- **`FileAnalysis.namespaceAliases`** is a C++ file's namespace aliases (`namespace fixtures = club::league_internal::fixtures;`), the target as written, with `declaredIn` (the named namespace around it) and, for one in a block, `endLine`. Core resolves a call's qualifier through it (`aliasedQualifier`); the plugin never resolves the target.
- **`FileAnalysis.inlineNamespaces`** is the full path of each inline namespace a C++ file opens (`league::v2` for `namespace league { inline namespace v2 {`). Core reads a path written through the enclosing namespace (`league::Club`) as reaching what the inline one declares (`withoutInlineNamespaces`).
- **`FileAnalysis.namespaceBodies`** is every named namespace a C++ file opens a body of, as its full path (`league`, `league::pitch` from a one-line `namespace league { namespace pitch {`; `kit` from `namespace kit { using motors::Car; }`); a body holding only forward declarations (`namespace kit { class Bench; }`) or nothing is left out. Core counts each of its names as a project namespace when it decides whether a `::` path is written through a foreign one (`projectNamespaceNames`).
- **`ImportInfo.includeStem`** is a preprocessor include's file name without its extension (C/C++ `#include "club_ops.h"` → `club_ops`). An include binds no name, so `specifiers` stays empty; the stem is the one fact the readers that take a header named like its main declaration (`Club.h` → `Club`, `utility.h` → `namespace utility`) consult — reference links, a qualifier's header, the import index, the component graph's guesses, dead-code requests, impact `mayRead`. Core never derives a stem from a source path.
- **`ImportInfo.reexported`** marks an import that hands its module on to the importers of this one (Swift `@_exported import`); **`FileAnalysis.declaredModules`** is the modules a build manifest declares, each with its directory; **`FileAnalysis.handedOnTypes`** is the types of other modules a file hands on by an alias of the same name. All three only tell core what a file can name; absent, nothing is refused.
- **`ClassInfo.owner`** is the owner path a plugin states where the class's lines do not show it (a TypeScript `namespace Left { class Builder }` → `Left`); every other owner is derived from line containment in [../core/owner-paths.ts](../core/owner-paths.ts), for the languages whose manifest sets `lexicalClassRanges`, or `twinClassesByOwner` for the names a file declares in two scopes. The plugin reports the fact; core spells the id.
- **`FileAnalysis.inlineModules`** is the inline `mod` blocks a file writes (Rust): name, the `::` path the plugin writes into a function's name, and the block's lines. Core gives each plain function inside one its module path in its id (`pitch.run`); the plugin states the fact, core spells the id.
- **`ClassInfo.idPath`** is the class's whole path as its id spells it (`Left.Builder`) where `name` is the source's qualified label (C++ `Left::Builder`, which stays the label) and the lines show no owner (members defined outside the class, stubs for them). `ownerIndex` gives the class that id and every member named through its label (`Left::Builder.build`) the id `Left.Builder.build`; core never parses a label or an id back into a path, and `symbolAnswersTo` reads a typed `::` path as the `.` path.
- **`FunctionInfo.accessor`** (`get` / `set`) marks a method that is one half of a property (TypeScript `get size()` / `set size(v)`); the overload spelling in [../core/owner-paths.ts](../core/owner-paths.ts) leaves such a pair alone. Plugins of a language with overloading state it, or the pair would read as two overloads.
- **`ValueFlowFact`** (`FunctionInfo.valueFlow`, `FileAnalysis.moduleValueFlow`, both optional) is how a plugin tells the value-flow solver where a function value travels: `seed` (a cell holds a function named as written; a lambda's states in `calls` where the body calls it), `copy`, `arg` (a cell passed as written argument `index` of the call — `CallInfo.name` on that line), `result`, `return`, `invoke` (the call runs what a cell holds). Cells are `{ name, member? }`, and the cell a fact writes also says when the store outlives the run (`kept`, `into`); the plugin never resolves a name, a type or an import — core does, in [../core/value-flow.ts](../core/value-flow.ts).
- `ClassInfo.callBuilds: false` — a call of the type's name builds no value of it (a Rust struct with named fields, an enum); absent, a call may build it.
- `ClassInfo.memberSpanOnly` — a stand-in class for a type declared elsewhere (a Go type's methods in another file); its `line`..`endLine` span only its members, so it claims no function by extent. Written into the per-file JSON.
- `ClassInfo.opaqueBase` — a base is written as a type no class stands for (a C++ template alias, `Pick<T>::type`): the class may hold members no read base declares, so a declared receiver of it refuses no unique method by name.
- `ClassInfo.assignedMembers` — the members the file's statements give a class beside its declaration, of the names another class of the file declares; `*` where they may give any. A lookup that finds no declared member must not take the class for one without it.
- `FunctionInfo.returnTypePath` — the namespace path the result's class is written with, beside the simple name in `returnType` (PHP); omitted for a bare name.
- `ClassInfo.supertypePaths` — the namespace path a supertype is written through, by its simple name, where `extends`/`implements` hold the simple name alone (PHP); a plugin that keeps the written path in those lists omits it.
- `ClassInfo.refusesTemporaryOf` — the types a deleted one-argument constructor takes by rvalue reference (C++ `Tolerant(std::string&& s) = delete;` → `std::string`): a temporary of such a type builds no instance, so the overload pass never sends one to a parameter of the class. Never the class's own type (its deleted move constructor): a temporary of the class still binds to a `const&` parameter.
