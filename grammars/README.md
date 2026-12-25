# Grammars — choosing a language's front end

A language is read by one of three front ends. All three produce the same `FileAnalysis`:

| Front end | Where | Used when |
| --- | --- | --- |
| tree-sitter (the plugin's own path) | `src/parsers/parser-manager.ts`, `meta.grammar` | a wasm grammar loads and real code parses with almost no `ERROR` nodes |
| a second front end beside the patterns: ANTLR (`meta.antlr`, [antlr/](antlr/README.md)) or tree-sitter (`meta.treeSitter`) | `src/parsers/antlr/`, `src/extractors/plugins/shared/tree-sitter-front-end.ts` | the patterns stay for every other extractor, and the parser supplies functions and calls; a file with syntax errors keeps the pattern reading (`FileAnalysis.frontEnd`) |
| patterns only (`RegexLangSpec`) | `src/core/regex-extractor.ts` | no grammar is viable |

A second front end can also run as a WebAssembly module of its own: Rust over the tree-sitter runtime and one grammar,
statically linked (`native/<reader>/`: Go's and Rust's). `native/` is one Cargo workspace: `reader-core` holds what every
reader shares (the module's exports, tree helpers, call names, the records and their JSON), and a reader crate adds
its grammar and the walk of its language and calls `export_reader!`. The JavaScript side is
`src/extractors/plugins/shared/native-reader.ts`; the list of modules is `scripts/native-readers.mjs`.

`node scripts/build-native.mjs` builds them (see its header) and writes `native/<reader>.wasm`, which is committed, so
a CLI build needs no Rust. `tree-sitter`, the grammar crates, the Rust compiler (`native/rust-toolchain.toml`) and the
wasi-sdk are pinned, and the build remaps source paths, so the module holds no local path and two builds on one system
give the same bytes. The module's `READER_VERSION` and the reader's TypeScript constant must match: a module of another
version is refused.

Each module carries the hash of its own sources (`sourcesHash`): the crates it links, their pinned packages, the
workspace settings that reach them, the compiler and the build script. Every module is built by itself, so a crate or a
dependency it does not link changes neither its hash nor its bytes. One exception asks for a rebuild that gives the
same code: a crate that turns on an optional dependency of a package the module links, which `Cargo.lock` then lists
for both. `native-reader.test.ts` fails when a module's sources have changed since, and the build fails when the
compiler read a file the hash leaves out.

`node scripts/check-rust.mjs` runs rustfmt, clippy and the crates' own tests (`src/tests.rs`); it needs no wasi-sdk.
Clippy refuses std's `HashMap` and `HashSet` (`native/clippy.toml`), whose order differs from run to run. A map that
only answers for a key is `LookupMap` or `LookupSet` (`native/reader-core/src/lookup.rs`), which cannot be listed;
entries to list go in a `BTreeMap` or a sorted `Vec`.

`.github/workflows/native-readers.yml` runs those checks, builds the modules again on Linux and fails when a committed
one reads the Rust or Go standard library differently (`scripts/check-native.mjs`: the bytes may differ between
systems), and packs the CLI and runs it from the tarball. `scripts/smoke-tarball.mjs` reads one file with each module,
so a new module needs a case there.

## Rules

- **Keep the pattern reading.** A parser front end is a feature flag (`src/core/feature-flags.ts`, `--feature no-<name>`)
  with the patterns as the per-file fallback. Never delete the fallback when a parser becomes the default.
- **Measure before you choose.** Before you adopt a grammar, measure the share of real files that parse with errors,
  and the share of bytes in `ERROR` nodes, on several real repositories per language. Small valid snippets prove
  nothing: two grammars that read snippets cleanly left half of real code in `ERROR`. Then compare the readings with
  `node scripts/ab-features.mjs <project>`, and look at every disagreement you sample before you call either side
  right.
- **Readings must not depend on file order.** Read a corpus forward and in reverse, in two processes, and compare
  every file's reading. A shared prediction cache, or a predicate that reads per-file state, breaks this (see
  `src/parsers/AGENTS.md`).
- **Bump `EXTRACTOR_VERSION`** when the default front end changes for a language. Feature flags are part of the
  cache stamp (`extractorStamp()`), so a run with a non-default flag never reuses another run's cache.
- **Pin what npm gets wrong.** Where the npm release is old or ships no loadable wasm, depend on an upstream commit
  and build the wasm in `scripts/setup-grammars.mjs`. Patch the scanner in `scripts/grammar-patches.mjs` when it
  cannot link in Wasm (`fprintf`/`exit`), or keeps state across parses. Record the pin, and the reason for it, on
  this page.

## tree-sitter grammars on npm (checked under web-tree-sitter 0.27)

- **Load:** bash, powershell, groovy, fsharp, julia, ocaml (+ `ocaml_interface`), batch, css, ruby, scala, haskell,
  elixir, objc, `@davisvaughan/tree-sitter-r`, `@tree-sitter-grammars/tree-sitter-zig`,
  `@tree-sitter-grammars/tree-sitter-lua`.
- **Load, but too many `ERROR`s on real code:** groovy and powershell. Both stay pattern-only.
- **Don't load:** `tree-sitter-v`, npm's `tree-sitter-dart` (pinned to an upstream commit instead), and anything from
  the `tree-sitter-wasms` bundle (old emscripten dylink format: "getDylinkMetadata").
- **No wasm shipped:** scss, haxe, d, scheme, commonlisp, cuda, pkl, the unscoped `tree-sitter-zig`, and Swift
  (built from a patched upstream commit).
- **Not on npm:** crystal, nim, racket, fortran, raku, sml, mojo, coffeescript, autoit, ahk, vbscript, less.
- **Never install** `tree-sitter-r`, `tree-sitter-pkl` or `tree-sitter-erlang`. They are npm `0.0.1-security`
  placeholders that replaced removed malware.
- C and C++ tree-sitter grammars failed on 30–56 % of real files (macros, unknown typedefs). C and C++ are read by
  ANTLR with a token-level first pass instead.
