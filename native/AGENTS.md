# native/ — the analyzer's Rust

One Cargo workspace. Its reader modules are committed as `native/<name>.wasm`, so a build of the CLI needs no Rust.
How one file works is in its own `//!` header; how one check works is in the header of its script.

## The crates

| Crate | Holds |
| --- | --- |
| [reader-core/](reader-core/src/lib.rs) | what every reader shares: the module's exports (`abi.rs`), tree helpers, call names, the records and their JSON |
| [go-reader/](go-reader/src/lib.rs), [rust-reader/](rust-reader/src/lib.rs) | one grammar and the walk of its language each, exported with `export_reader!`; built as `go-reader.wasm` and `rust-reader.wasm` |
| [js-regex/](js-regex/src/lib.rs) | JavaScript's regular expressions; the only code that names the engine behind them |
| [lookup/](lookup/src/lib.rs) | `LookupMap` and `LookupSet`: hash maps that answer for a key and cannot be listed |
| [model/](model/src/lib.rs), [model-output/](model-output/src/lib.rs) | the analysis as Rust types: the facts of a file, the sub-projects, the symbol links, what the linker takes and gives, and what the plugins state (`PluginFactsTable`); and, built on it, the summary and the report payload. `src/generated/` is written from the TypeScript types by [generate-model.mjs](../scripts/generate-model.mjs), never by hand. [recording.rs](model/src/recording.rs) reads a recorded run of the linker. The model also holds what every crate over it needs once: `Writer` for JSON (`key`, `list`), what a sign or a word is, the names a pattern of a parameter binds ([destructuring.rs](model/src/destructuring.rs)), the element of a collection's type ([collection_element.rs](model/src/collection_element.rs)), how a written type is taken apart ([type_text.rs](model/src/type_text.rs), [split_top_level.rs](model/src/split_top_level.rs)), which signs of a text stand outside of its strings and which bracket closes another one ([outside.rs](model/src/outside.rs): the caller says its quotes, escapes and brackets; `Hidden::NONE` where nothing hides), the first and last UTF-16 units of a text ([js.rs](model/src/js.rs)), and when a path is one of a test ([test_path.rs](model/src/test_path.rs)) |
| [link/link-api/](link/link-api/src/lib.rs) | what a language gives the linker (`Hooks`) and what the linker gives it back (`Run`, `ImportCx`, `Memo`, `Texts`) |
| [link/link-shared/](link/link-shared/src/lib.rs) | what core and the languages share of the linker: paths, the resolution of an import by path rules (`FilePathMap`), and what a dispatch resolver is and is given ([dispatch/](link/link-shared/src/dispatch/mod.rs)) |
| [link/link-core/](link/link-core/src/lib.rs) | the linker itself: which definition a call means |
| `link/link-<folder>/` | the hooks of one plugin folder each, where it gives more than how an import names a package, and its dispatch resolvers in `src/dispatch/`; `[workspace.metadata.languages]` in [Cargo.toml](Cargo.toml) names them |
| [link/link-import-keys/](link/link-import-keys/src/lib.rs) | the plugin folders that give nothing yet but how an import names a package, a file each; one that gives more gets a crate |
| [link/link-plugins/](link/link-plugins/src/lib.rs) | `PLUGINS`: the languages with a crate or a file in one, and `RESOLVERS`: the dispatch resolvers of all plugins; its tests compare both with TypeScript |
| [linker/](linker/src/lib.rs) | a whole run as a module: it reads the input in pieces, links as `linkChain` does, and writes the output and what goes into the input in pieces. Its memory grows by half of itself (`room.rs`), because many small steps make V8 collect its heap again and again. `CLARIFYDOC_ENGINE=rust` or `both` calls it; by default the TypeScript links. It is the first of several passes: a pass is a type with its own parts of the input ([pass.rs](linker/src/pass.rs) lists them and says what each leaves for the others), never an export of its own. Texts come in as JSON, paths and graphs as whole numbers ([numbers.rs](linker/src/numbers.rs), written with [numbered.ts](../src/core/numbered.ts)). [edges.rs](linker/src/edges.rs) runs on the session that the linker leaves; [graph.rs](linker/src/graph.rs) has the three steps of `pass-graph`, which need none and are called by [graph-module.ts](../src/core/graph-module.ts). A new pass is a file here, one in TypeScript, and its number in `PASSES` of both sides |
| [pass/pass-graph/](pass/pass-graph/src/lib.rs) | what the graphs of a project say of its files: communities, topology insights, blast radius. Core, over borrowed tables: a file is a number, and the caller says how the facts came in. A pass behind the linker gets a crate under `pass/` |
| [pass/pass-edges/](pass/pass-edges/src/lib.rs) | what the final links say to the graphs, over the session of the linker: calls through generated bindings, the links that only a shared name makes, the edges of links, supertypes and embedded files, and what opens a component or a form. How a language opens one is in its own crate (`LAUNCHES` of link-plugins) |
| [pass/pass-classes/](pass/pass-classes/src/lib.rs) | the class a written supertype means (`ClassIndex`), with the bindings of the imports as they stood before the linker named its parts anew |
| [file/file-core/](file/file-core/src/lib.rs) | everything that is read of one file whatever its language: the lines and what stands in them, functions, calls, imports, complexity, the scans (`flags.rs`, `security/`), and the JSON of it. A function, an import, a call, a class with its fields, a relation of an entity and a source of data are one record each, whichever way the file is read and whatever the language ([facts/](file/file-core/src/facts/mod.rs)): a language that says more fills more of it, and one that needs a new field adds it there, to the struct and to its table of keys. The types that all of these name are found in one place ([references.rs](file/file-core/src/references.rs)). The keys of a record stand in one table, in the order in which they are written; a record that was made another way says in its `order`, a list of pairs, which key stands behind which other one, `""` for the front ([keys.rs](file/file-core/src/facts/keys.rs)). Facts borrow from the text and are written straight out. [marks.rs](file/file-core/src/marks.rs) finds the words of all scans in one pass: a pattern there that gains a word needs it in `WORDS` too, with the group whose words look like it. What is a fact of one language only is a `Record` of that language ([records.rs](file/file-core/src/records.rs)): it writes its own keys, and file-core knows the place of each list. A document in YAML or JSON is read into a tree with lines by [document.rs](file/file-core/src/document.rs). What it does not read (nested too deep) it says with `Facts::fail`, and TypeScript reads the file. Shared by all: the names in a type ([type_names.rs](file/file-core/src/type_names.rs)) what a route says first and what guards it ([routes.rs](file/file-core/src/routes.rs)), and the scripts that a file runs ([spawns.rs](file/file-core/src/spawns.rs), given the calls of the language). Its feature `testing` gives the tests of the languages the maker of random texts |
| `file/file-<folder>/` | what one plugin folder gives file-core (`Spec`): the patterns of its languages, what it reads by hand (`facts`), words and rules of its own for the scans (`Search::new`), and which files with its ending are none of its own or another language's to read (`claim`, what `preprocess` is in TypeScript; the reason it gives is the text the TypeScript has). What the language changes of its analysis once that is there (`postExtract` in TypeScript) it gives behind `Facts::after`. A second language changes nothing in file-core: its crate, its line in [reader.rs](file-reader/src/reader.rs) and in [Cargo.toml](Cargo.toml), and `readInRust` in its manifest. Whether the files are searched (`skipSecurityScan`) and the types that are none of a project (`builtinTypes`) are not repeated here: TypeScript hands them over (`tell` in [file-module](file/file-module/src/lib.rs)). Whether paths of tests have a rule is compared by `src/core/scan-patterns.test.ts`. A language with no grammar and no `Program` has only what its patterns say: its functions have no types of parameters or results, and every function and class is exported |
| [file/file-tree/](file/file-tree/src/lib.rs) | the tree of a file for the languages that are read with a grammar of tree-sitter: `read` parses and copies the tree into one list, whose offsets are bytes of the text. Kinds and fields are numbers: a language lists the names it reads in `file_tree::kinds!`, and one that the grammar has not stops the first file. A text whose tree has an error is parsed again as UTF-16, because the grammar sees the bytes there and the TypeScript side parses UTF-16. A language with several grammars makes them a `Family` ([family.rs](file/file-tree/src/family.rs)): a kind or a field has one number in all of them, that of the first grammar, and what only another one has stands behind |
| [file/file-syntax/](file/file-syntax/src/lib.rs) | what is read of a file through its tree whatever the language, the tree path of `file-analyzer.ts`: from what a language has found on its walk (`Found`: functions with their calls, imports, sources) to the JSON. Which calls stay and what each is, complexity, the types named by calls, doc comments, errors of the tree and frameworks are here. A language leaves a file to TypeScript with `Found::failed`. The scans, the tables of a SQL text ([queries.rs](file/file-core/src/queries.rs)) and the sentence of a comment ([docs.rs](file/file-core/src/docs.rs)) are file-core's, for every way of reading |
| [file/file-bash/](file/file-bash/src/lib.rs) | Bash and bats, and the first language with a grammar: its walk over the tree, what a command means, and the text that a test of bats is parsed as. It is a module of its own, `file-bash.wasm` |
| [file/file-program/](file/file-program/src/lib.rs) | what is read of a file with functions, types and calls whose tree gives only the functions and calls, and whose lines give the rest: `extractWithRegex` for such a language. The language gives a `Language` (its words, its tree, its patterns) and a `Program` (its types, routes, data), whose functions stand in the order they are asked for (`classes` says only which function is a method of which type: `move_methods` in [functions.rs](file/file-program/src/functions.rs) moves them for every language, and tells a method that was made of the lines what the tree says); `file_program::read` is the `read` of its `Spec`. A line has its forms once ([forms.rs](file/file-program/src/forms.rs)): as it is written, without comments, without what strings hold; a further form of a language is a `Code` that `Forms::joined` makes of the lines; `Forms::hold` and `Forms::keep` let a text that was made live as long as the file, and [body.rs](file/file-program/src/body.rs) cuts the body of a function out of one. What only such a language has is here (`Route`, what is registered: [registrations.rs](file/file-program/src/registrations.rs)); every other record is file-core's. The fields of an entity that stand for another one are no columns and go out in [entities.rs](file/file-program/src/entities.rs), as in `src/extractors/entities/index.ts`; those of a schema (GraphQL, OpenAPI) stay. Of a file whose tree has an error the lines give the functions and calls as well. [metrics.rs](file/file-program/src/metrics.rs) counts how hard a function is to follow while it reads its lines; what a language has of its own there is its `Blocks`; one whose constructs are expressions is read word by word ([expressions.rs](file/file-program/src/metrics/expressions.rs)), and its cyclomatic number with it. [names.rs](file/file-program/src/names.rs) finds where a text uses, calls or reaches into a name. What `EntityExtractor` gives each mapper is here once: whole statements ([statements.rs](file/file-program/src/statements.rs)), members with their attributes ([members.rs](file/file-program/src/members.rs)) and the type inside its wrappers ([core_type.rs](file/file-program/src/core_type.rs)). |
| [file/file-schema/](file/file-schema/src/lib.rs) | the types of a schema and what the documents of clients ask for (`graphql-sdl.ts`, `graphql-operations.ts`), for files of their own and for the texts in code that hold one |
| [file/file-taint/](file/file-taint/src/lib.rs) | where the values of a request go in a tree (`handler-taint.ts`), for every language whose `Language::taint` calls it: which values of a function come from outside, what they pass through and where they end, and what a helper does with its parameters ([walk.rs](file/file-taint/src/walk.rs)). The tree is one of the runtime (`Part::of`) or the copy that `file-tree` makes (`Part::of_copy`): only [part.rs](file/file-taint/src/part.rs) knows which. What a language calls outside, dangerous or safe, and the kinds of its tree, it gives as a `TaintSpec` ([spec.rs](file/file-taint/src/spec.rs)), where the dangers that every language has (`Danger::sql`, `Danger::program`, …) need only the call and the argument; no name of a language stands in the crate |
| [file/file-walk/](file/file-walk/src/lib.rs) | reader-core for a crate that takes the walk of a reader in as its own part, so that there is one walk: `export_reader!` makes a function there instead of the exports of a module |
| [file/file-go/](file/file-go/src/lib.rs) | Go: the walk of go-reader (`#[path]`, named under `sources` in its manifest, where `sourcesHash` reads it) and all that is Go's own of the lines, a file for each file of the plugin. It is a module of its own, `file-go.wasm`. |
| [file/file-rust/](file/file-rust/src/lib.rs) | Rust: all that is Rust's own of the lines, a file for each file of the plugin. The walk of rust-reader is a crate of its own, [file/walk-rust/](file/walk-rust/Cargo.toml), whose root is the reader's `lib.rs`: its modules name each other from the root of their crate. What several of its files ask for is read once ([once.rs](file/file-rust/src/once.rs)). The taint part parses the text a second time, with every `&raw` that is no pointer spelled another way, and takes the words from the text itself. It is a module of its own, `file-rust.wasm` |
| [file/file-javascript/](file/file-javascript/src/lib.rs) | the trees of JavaScript and TypeScript: which of the three grammars reads a text (`Grammar::of`), and their one numbering (`family`). Each grammar is a crate of its own in [grammars/](file/file-javascript/grammars/typescript/Cargo.toml), because `grammar-build` compiles one folder. Their tables share nothing: only the scanner of the two TypeScript grammars is the same code, two kilobytes of it. [analysis.rs](file/file-javascript/src/analysis.rs) is the order of `readWithGrammar`, and each reader has a file with its name in TypeScript. A reader is given the `Index` ([index.rs](file/file-javascript/src/index.rs)): the nodes of each kind, lines and columns, and the tables that several readers ask, one line each in `tables!`. What is asked of the same node again and again is kept there too, by node ([per_node.rs](file/file-javascript/src/per_node.rs)). [syntax.rs](file/file-javascript/src/syntax.rs) has the steps from node to node that every reader takes. What most of them ask has one function: of a node (what a call is given, what a statement declares, what stands under parentheses and types) in [node_helpers.rs](file/file-javascript/src/shared/node_helpers.rs), of a name or a pair in [node_utils.rs](file/file-javascript/src/node_utils.rs). The walk that finds functions and classes is [reader.rs](file/file-javascript/src/functions_classes/reader.rs); it keeps its own stack. What the calls of a body are is in [call_graph.rs](file/file-javascript/src/shared/call_graph.rs), with what only this language knows of a call in [call_hooks.rs](file/file-javascript/src/call_hooks.rs), and [classify.rs](file/file-javascript/src/shared/classify.rs) says where each leads. The routes of a server that is told of them by calls (Express, Koa, Hono, Fastify, AdonisJS) are read in two steps in [routes/express/](file/file-javascript/src/routes/express/mod.rs): each call, and then what the rest of the file says of its router; what a call was read with stands beside the route as a `Met`. The records ([records/](file/file-javascript/src/records/mod.rs)) name their keys in the order of the JSON; one whose keys can stand elsewhere has an `order`. A tree deeper than `DEEPEST` in `analysis.rs` is left to TypeScript, which gives up before that, so a reader may call itself for each level of a tree; it counts for itself how deep it goes in what is no tree (a type in a comment, a template). The passes over the whole project are not there. It is a module of its own, `file-javascript.wasm` |
| [grammar-build/](grammar-build/src/lib.rs) | what a build script calls to compile the C sources of a grammar from its npm package, the version the TypeScript side runs. The crate names their folder in its manifest (`c-sources`), where `sourcesHash` and the licence check read it. Cargo needs `npm ci` for these crates, and a C compiler: the wasi-sdk for a module |
| [go-grammar/](go-grammar/src/lib.rs) | the Go grammar for every crate that reads Go: our copy of tree-sitter-go with Go 1.26's `new(<value>)` and methods with type parameters ([grammars/](../grammars/README.md), "A rule of our own") |
| [rust-grammar/](rust-grammar/src/lib.rs) | the same for Rust: our copy of tree-sitter-rust with `unsafe extern "C" { … }` |
| [file/file-module/](file/file-module/src/lib.rs) | the reading of one file as a module: a file goes in as the bytes it was read from (as its text where they are no UTF-8), the JSON of its analysis comes out, compact. A crate becomes such a module by its list of languages (`Open::of`). A language can ask for other files of the project first (`Answer::Asks`; a path that ends in `/` is a folder, and the answer to it the paths of its scripts from the root), each once. TypeScript writes the JSON anew where it wants a value on each line, or where it gives an import of a language read by patterns another source; a language with a grammar is read once more with the other names, because its calls are told by them. `CLARIFYDOC_ENGINE=rust` or `both` calls the module that the manifest of a language names (`readInRust`) |
| [file-reader/](file-reader/src/lib.rs) | the module of the languages without a grammar. Built with the feature `faults` it traps on a path with `faults/trap` in it and never returns on one with `faults/stay`; the build script never sets it. With the feature `trial` it knows one language more ([trial.rs](file-reader/src/trial.rs)), which refuses files and hands files on: `node scripts/build-engine.mjs file-reader-trial` builds that module ([file-reader-trial/](file-reader-trial/src/lib.rs)) for `src/core/file-reader-trial.test.ts`, and nothing else loads it. A run with it peaks 9 to 14 MB higher: V8 compiles the module in tasks beside it, once per process and whatever the size of the repository |

A reader's JavaScript side is [native-reader.ts](../src/extractors/plugins/shared/native-reader.ts). The list of the
readers is `NATIVE_READERS` in [scripts/native-readers.mjs](../scripts/native-readers.mjs). The linker's side is
[linker-module.ts](../src/core/linker-module.ts), the file reader's
[file-reader-module.ts](../src/core/file-reader-module.ts). These modules (`ENGINE_MODULES`, with one for each language that has a grammar) are not committed and not
published: `node scripts/build-engine.mjs` builds them, `npm run build` copies what is there, and the tests that need
one are skipped without it. What the two sides hand each other has a number (`VERSION` in the `lib.rs` of the crate,
`LINKER_VERSION` and `READER_VERSION` in TypeScript): a change of it changes both.

**The next language with a grammar** brings a crate `file/file-<folder>` like Bash's: a `cdylib` with the grammar's
package in its manifest (`c-sources`), a line in `ENGINE_MODULES`, one in `[workspace.metadata.languages]`, and
`readInRust: "file-<folder>"` in its manifest. Its path is the one it has in TypeScript, and `parsing` in its manifest says
which:

- **`parsing: "tree-sitter"`** (Bash; `readWithGrammar` in [file-analyzer.ts](../src/core/file-analyzer.ts)): a `Spec` whose
  `read` calls `file_syntax::analysis`, and a `Syntax`: the grammar, one walk that gives `Found`, the kinds that count for
  complexity, and the roots of requests.
- **`parsing: "regex"` with a parser of its own** (Go, Rust; `readWithPatterns`, where the parser gives a `ParsedStructure`):
  a `Spec` whose `read` is `file_program::read` and a `Language` and a `Program` like Go's. The tree gives only the functions
  with their calls, the calls outside of them and the flow of values; all else is read from the lines, and the keys stand
  in that order. Its reader is taken in, not copied: as a crate of its own like [file/walk-rust/](file/walk-rust/Cargo.toml), which works for
  every reader (Go's `#[path]` is compiled a second time and cannot say `crate::`). A text that is generated or too long has no
  tree, and its functions come from the lines; `frontEnd` says so in the JSON.

What several languages have in their trees beyond that (arguments and typed receivers of calls, the names an import brings in,
classes, routes, screens, entities, sources that follow from an import) stands in file-javascript's `shared/` and beside it, in
the shape JavaScript needs. The next language that needs a part of it moves that part to file-syntax and takes it from there.

## Rules

- **Core names no language.** `[workspace.metadata.languages]` in [Cargo.toml](Cargo.toml) is the one place that says
  which crates, or files and folders inside a crate, belong to a language. All the rest is core: no language id, file
  ending or grammar in it, and no dependency on a language's crate. A key there is the name of the plugin folder
  (`java-kotlin`), and the code of two languages that share a folder is one crate.
- **Nothing at module level changes while a file is read**: no `static mut`, no `thread_local!`, no `static` that holds
  a cell, a lock or an atomic. A `LazyLock` that computes one value is fine, and so is a `OnceLock` as long as its value
  comes from no argument: not from a `set`, nor from a `get_or_init` that uses one. The lock itself is not handed on
  (`&LOCK`), because the check cannot see a `set` there.
- **Nothing that is put out comes in a hash map's order.** Entries to list go in a `BTreeMap` or a sorted `Vec`; a map
  that only answers for a key is a `LookupMap` or a `LookupSet`.
- **A JavaScript pattern is written `js_regex!(r"…", "g")`**, and `dynamic(…)` when it is put together while running,
  with every piece of text in it through `escape`. Its text stands in the source, so that the pattern check can read it.
  Each one needs a test that uses it: a wrong pattern panics on its first use. The forms `js_regex` refuses, and where it
  differs from V8, are listed in its `src/lib.rs`. Its cases (`js-regex/tests/cases.mjs`) carry V8's own answers, never typed
  ones; `cargo test -p js_regex` runs them.
- **A helper is written once.** What two readers need goes in `reader-core`, what the hooks of two languages need in
  `link-shared`.
- **What only a run knows stays out of every output.** Such a field is in `MEMORY` of
  [model-layout.mjs](../scripts/lib/model-layout.mjs), and the model refuses it in JSON; `model::recording` alone reads and
  writes it.
- **A function that stands for a TypeScript one says so** in a comment above it, with the hash of that function:
  `// port: src/core/car-linker.ts#linkCars@3f2a9c1d77e0` (`node scripts/ported-functions.mjs --hash <file>` prints it).
  So does what stands for a constant: a table or a pattern that is copied carries the mark of the constant it is from.
  Under `file/`, a pattern that Rust matches by hand is written out in a Rust test that compares the two, and
  `src/core/scan-patterns.test.ts` compares every pattern and word list with the TypeScript. It finds the TypeScript by the
  marks and the languages by `readInRust`. A key of a manifest or a `RegexLangSpec` that the reader does not know fails in
  `src/core/file-reader-module.test.ts`: teach it to the reader, or list it there as none of one file.
- **A branch that is not ported states its TypeScript line**, `outside!(1204)` or `never!(test, "garage", 88)`. After adding
  one, and after the TypeScript moved, run `node scripts/ported-functions.mjs --fix-lines`: it records in
  [stops.txt](stops.txt) what each number stands for and writes the ones that moved. Never shift them by hand; a stop of
  a function that changed is read again and confirmed with `--take-lines <file>#<function>`.
- **A lint of Clippy is turned off by `#[expect(clippy::…, reason = "…")]`**, never by `allow`: it says why, and it
  fails once it is not needed.

## The linker

[link-core](link/link-core/src/lib.rs) is `symbol-linker.ts` and what it asks; `tail/` is also `value-flow.ts`, `symbol-dedup.ts`,
`route-liveness.ts` and the smaller files that work on the links of a whole run (their `port:` marks name them). How it is laid out:

| Part of `link-core/src/` | Holds |
| --- | --- |
| [tables/](link/link-core/src/tables/mod.rs) and the folders beside it | what is made before the first call and the look-ups over it; each folder says in its header what it answers |
| [rules/](link/link-core/src/rules/mod.rs) | the rules that say what a call means, a folder by what they know of it; `resolve.rs` asks them all for a call |
| [body.rs](link/link-core/src/body.rs), `body/` | `resolveCallToDefinitionBody`: the order in which the rules are asked, a step a file |
| [calls/](link/link-core/src/calls/mod.rs) | what holds for one call while it is linked, the guards that put it back, and the loop over the files (`frame.rs`) |
| [tail/](link/link-core/src/tail/mod.rs) | the steps behind that loop, which work on the list of the links as a whole: a step a file, or a folder where it is long. `solve/` is the solver of `value-flow.ts`, `overloads/` is `pickOverloads` |
| [dispatch/](link/link-core/src/dispatch/mod.rs) | runs the dispatch resolvers of the languages, looks members up for them, and puts their links in |
| [written.rs](link/link-core/src/written.rs) | the lines that a link and the types of libraries are written as, for the output of a run and for the comparison |
| [basics/](link/link-core/src/basics/mod.rs) | what several folders need of a name, a call, its receiver, a caller, a package or overloads; the limits and names that TypeScript has once stand in `limits.rs`, the cuts of a written path or type in `names.rs`. Look here, in `groups.rs` (lists) and in `languages.rs` before you write a helper |
| [dump.rs](link/link-core/src/dump.rs), `dump/` | the tables and the answers as text, for the comparison with the TypeScript only. So are the two `questions.rs` in `tail/overloads/` and `tail/solve/`, which need private parts of their folders |

- **A question gives `Res<…>`.** A `Stop` means that a line is reached which is not ported, never "no link". It goes up
  to the call, which is then left without an answer.
- **A folder keeps its own answers** in its `Cache` (in `memo.rs` below `rules/`, else in `mod.rs`), and folders ask each other through
  functions of `Cx` only. What a single pass over the links keeps is a `State` (`tail/overloads/`).
- **What changes while a call is linked is changed through a guard** of [guards.rs](link/link-core/src/calls/guards.rs).
- **A link behind the loop is a number** ([links.rs](link/link-core/src/tail/links.rs)): several lists hold the same link, and
  a change through one of them shows in all. What TypeScript copies (`{ ...link }`) is a link of its own.
- **The key of a kept answer holds all that the answer depends on**, the line of the call too where a rule reads it.

## The hooks of the linker

A language is one record, `Hooks`: the functions of its plugin that are ported, each under the plugin's name for it
(`resolveImport`: `resolve_import`), with a record inside for each object of functions (`calls`, `lexicalConstants`).
Which functions the plugin has says the plugin table, whose flags TypeScript writes. A language without a crate is in no
list.

- **A hook is in one of three states.** A flag and a function: it is asked. A flag alone: it is not ported. No flag: the
  language has no such rule, and the linker branches on that. The linker asks through the run,
  `run.ask(language).resolve_import()?`, and a hook that is not ported gives `NotAnswered`, which the run counts by hook
  and language. It ends the work that needed the answer, up to where the linker leaves the call unanswered. It never
  becomes `None`, a default or a kept answer: that would say the language has no such rule. `run.hooks(language)` has the
  functions alone and says nothing of a missing one. The hooks that are not ported stand in
  [open-hooks.txt](open-hooks.txt), a line for each language and hook; take the line out when you port one. None is
  open now.
- **What is ported in part keeps the shape of the answer.** A function that so far finds nothing or stops returns `Res<()>`;
  one that TypeScript answers with yes or no returns `Res<bool>`, so that its caller already reads as it will.
- **A dispatch resolver has no flag.** All of them are rows of
  [resolvers.rs](link/link-plugins/src/resolvers.rs), in the order that the linker runs those of one priority in.
- **The run is given data only**: the model, the files, the sub-projects and the plugin table. It makes its look-ups
  (`run.shared()`) and the package roots itself.
- **Who depends on whom:** `link-shared` on `link-api`; a language's crate on both, and on no other language's; only
  `link-plugins` on the languages.
- **A hook takes numbers and gives texts.** A file is a `FileId`, a name that a fact holds a `Str`; a text it makes is a
  `String` or a `Cow`. It adds nothing to the model. A text that has to outlive the call is kept in `run.texts`, beside
  the model, and a value that a language builds once for a run in `run.memo`, under a type of its own.
- **An ending of a file comes with the plugin table.** `link-shared` has two patterns of its own, constants of
  `link-scoring.ts`, and `link-cases.test.ts` holds them together.

To port a hook:

1. Give it its form in [hooks.rs](link/link-api/src/hooks.rs).
2. Write it in the crate of its plugin folder. A new crate is `link/link-<folder>`: a line in `[workspace.dependencies]`
   and one in `[workspace.metadata.languages]`, and a row in [PLUGINS](link/link-plugins/src/lib.rs). Its record states
   what is ported and ends with `..Hooks::NONE`.
3. Ask it in the crate's `tests/cases.mjs`, over invented files. A new function needs its line in
   [answers.mjs](link/link-plugins/tests/answers.mjs) and in [typescript.rs](link/link-plugins/tests/typescript.rs).
   `node native/link/link-plugins/tests/answers.mjs` writes what the TypeScript function says, never typed by hand, and
   `cargo test -p link-plugins` compares. A field of the table that no ported function read before goes into `READ` there.
   Ask what two engines read differently: letters of two UTF-16 units and those whose case changes their length, empty
   names, `..` above the root, two files of one name, a name that nothing has.
   `CLARIFYDOC_LINK_CASES=<file>` compares one more file of questions, as those over a real repository.
   `cargo run -p link-plugins --example ported` prints the ported hooks of each language as JSON.

To write a dispatch resolver:

1. Its id is a line of [resolver_ids.rs](model/src/resolver_ids.rs), by the alphabet.
2. It is one function in `src/dispatch/` of its language's crate, from a `DispatchCx` to `DispatchLink`s.
3. Its row stands at its place in [resolvers.rs](link/link-plugins/src/resolvers.rs), with its `Owner`: the plugin that has
   it, and the languages that load that plugin.
4. Its questions are `["dispatch", ["<id>.<first language>"]]` in the `tests/cases.mjs` of its crate, over a world of
   invented files built with [worlds.mjs](link/link-plugins/tests/worlds.mjs). They have no member lookup: what a resolver
   asks of `members` is tested in `link-core`. A test in Rust asks through `without_linker`.

What it keeps to:

- **It reads files, paths and routes through the `DispatchCx`.** `files()` are those of its languages, not all of the run;
  `sees(file)` says whether one is among them, and `resolve_seen` resolves an import to one; `routes_of` leaves out the
  routes that the linker has dropped, which `routes` of the record still has. A link says neither its id nor that it is a
  dispatch.
- **What several resolvers of the same languages make of the files** is made once for all of them, with `seen.once`.
- **What most resolvers need is in [link_shared::dispatch](link/link-shared/src/dispatch/mod.rs)**: `functions_of`,
  `function_named`, `class_named` and `setup_of` for a file, `Classes` for all files, `Spot::of_method`, `Spot::at` and
  `by_text` for a link, `Ways` for links that are each given once. Beside it are `written::ends_with_part` for the end of a
  path or a dotted name, and `Run::at_key` and `own_value` for a value of a record by a text.
- **A resolver of JavaScript reads components through [`Children`](link/link-javascript/src/dispatch/children.rs)** or
  `TagSources`, never `components` of the record: they give the tags of a namespace import (`<Club.Card>`) with the file
  they come from. Beside it are the handlers, how a target is drilled down to and the lines of the functions of a file
  (`Spans`) in `targets.rs`, and what a name is imported as in `modules.rs`.
- **`RouteFact.data` is read with a record of its own form**, through `facts_of` and `read_data`
  ([route_data.rs](link/link-shared/src/dispatch/route_data.rs)). Data of another form is a stop, never an empty value.

## The checks

| Check | Fails on | Runs |
| --- | --- | --- |
| [check-rust.mjs](../scripts/check-rust.mjs) | rustfmt, any warning of Clippy (for this machine and for the module's target, [clippy.toml](clippy.toml)), the crates' tests, a linked crate without its licence text | by hand and in the workflow; needs cargo, not the wasi-sdk |
| [check-licences.mjs](../scripts/check-licences.mjs) | a text in [licences/](licences/) that is missing, differs or belongs to no linked crate; `--write` takes them from the crates | in `check-rust.mjs` |
| [check-rust-source.mjs](../scripts/check-rust-source.mjs) | a language in core, its crate as a dependency there included, a grammar as one, a language's crate that depends on another's, `regress` as a dependency outside `js-regex/`, state at module level, a lint turned off without a reason (in a manifest too); exceptions with their reason in `scripts/rust-source-allow.json` | in the vitest suite, no cargo |
| [check-regex-safety.mjs](../scripts/check-regex-safety.mjs) | a pattern that can take exponential or quadratic time, one whose text it cannot read, `regress` named outside `js-regex/` | in the vitest suite, no cargo |
| [check-plugin-helpers.mjs](../scripts/check-plugin-helpers.mjs) | one function body in the code of two languages, or in a language's and in core, however the signature is written | in the vitest suite, no cargo |
| [generate-model.mjs](../scripts/generate-model.mjs) `--check` | generated code of the model that is behind the types; without `--check` it writes the code | in the vitest suite, no cargo |
| [link-cases.test.ts](../src/extractors/link-cases.test.ts) | a hook that a plugin got or lost, or an answer of a ported TypeScript function, that the files of `link/*/tests/` do not have | in the vitest suite, no cargo |
| [ported-functions.mjs](../scripts/ported-functions.mjs) | a TypeScript function or constant that changed since its Rust one was written, or is gone; a stop whose line moved or is not recorded | by hand |
| [native-reader.test.ts](../src/extractors/plugins/shared/native-reader.test.ts) | a module that was built from other sources | in the vitest suite, no cargo |
| [check-native.mjs](../scripts/check-native.mjs) | a committed module that a fresh build does not match | in the workflow, after `build-native.mjs` |

The workflow is [native-readers.yml](../.github/workflows/native-readers.yml). It runs `check-rust.mjs`, builds the
modules again on Linux (the bytes may differ between systems, so it compares what both read from the Rust and Go
standard libraries), packs the CLI and runs it from the tarball. Its job `engine` builds the two modules that are not
committed, runs the tests that need them and analyzes the CLI's own sources with both engines.

## Building the modules

`node scripts/build-native.mjs` builds the two readers and writes `native/<name>.wasm`. Run it after a change in a crate
that a reader links, and commit the modules with the sources. `node scripts/build-engine.mjs` builds the engine's modules,
which are not committed. What every module needs is in one place, `buildModule` in
[build-module.mjs](../scripts/lib/build-module.mjs). The `tree-sitter` runtime, the grammar crates, the compiler
([rust-toolchain.toml](rust-toolchain.toml)) and the wasi-sdk are pinned, and source paths are remapped, so a module holds
no local path and two builds on one system give the same bytes.

Each module carries the hash of its own sources (`sourcesHash`): the crates it links, the C sources they compile, their pinned packages, the
workspace settings that reach them, the compiler and the scripts that build it. A crate or a dependency that it does
not link changes neither its hash nor its bytes, and neither does `[workspace.metadata]`. One exception asks for a rebuild that
gives the same code: a crate that turns on an optional dependency of a package the module links, which `Cargo.lock` then
lists for both. The build fails when the compiler read a file the hash leaves out.

A change of what a reader emits also bumps the `READER_VERSION` of its crate and the TypeScript constant that is compared
with it: a module of another version is refused.

## Adding a crate

- Add it to `members` in [Cargo.toml](Cargo.toml), which has all of `link/` already, and to
  `[workspace.metadata.languages]` when it holds a language's code.
- A new dependency that is linked brings its licence text: `node scripts/check-licences.mjs --write`.
- A new module also goes in `NATIVE_READERS`, and [smoke-tarball.mjs](../scripts/smoke-tarball.mjs) reads one file with each.
