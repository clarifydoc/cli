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
| [model/](model/src/lib.rs), [model-output/](model-output/src/lib.rs) | the analysis as Rust types: the facts of a file, the sub-projects, the symbol links, what the linker takes and gives, and what the plugins state (`PluginFactsTable`); and, built on it, the summary and the report payload. `src/generated/` is written from the TypeScript types by [generate-model.mjs](../scripts/generate-model.mjs), never by hand. [recording.rs](model/src/recording.rs) reads a recorded run of the linker |

A module's JavaScript side is [native-reader.ts](../src/extractors/plugins/shared/native-reader.ts). The list of the
modules is `NATIVE_READERS` in [scripts/native-readers.mjs](../scripts/native-readers.mjs).

## Rules

- **Core names no language.** `[workspace.metadata.languages]` in [Cargo.toml](Cargo.toml) is the one place that says
  which crates, or files and folders inside a crate, belong to a language. All the rest is core: no language id, file
  ending or grammar in it, and no dependency on a language's crate.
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
- **A helper is written once.** What two readers need goes in `reader-core`.
- **What only a run knows stays out of every output.** Such a field is in `MEMORY` of
  [model-layout.mjs](../scripts/lib/model-layout.mjs), and the model refuses it in JSON; `model::recording` alone reads and
  writes it.
- **A function that stands for a TypeScript one says so** in a comment above it, with the hash of that function:
  `// port: src/core/car-linker.ts#linkCars@3f2a9c1d77e0` (`node scripts/ported-functions.mjs --hash <file>` prints it).
- **A lint of Clippy is turned off by `#[expect(clippy::…, reason = "…")]`**, never by `allow`: it says why, and it
  fails once it is not needed.

## The checks

| Check | Fails on | Runs |
| --- | --- | --- |
| [check-rust.mjs](../scripts/check-rust.mjs) | rustfmt, any warning of Clippy (for this machine and for the module's target, [clippy.toml](clippy.toml)), the crates' tests, a linked crate without its licence text | by hand and in the workflow; needs cargo, not the wasi-sdk |
| [check-licences.mjs](../scripts/check-licences.mjs) | a text in [licences/](licences/) that is missing, differs or belongs to no linked crate; `--write` takes them from the crates | in `check-rust.mjs` |
| [check-rust-source.mjs](../scripts/check-rust-source.mjs) | a language in core, a dependency of core on a language's crate, `regress` as one outside `js-regex/`, state at module level, a lint turned off without a reason (in a manifest too); exceptions with their reason in `scripts/rust-source-allow.json` | in the vitest suite, no cargo |
| [check-regex-safety.mjs](../scripts/check-regex-safety.mjs) | a pattern that can take exponential or quadratic time, one whose text it cannot read, `regress` named outside `js-regex/` | in the vitest suite, no cargo |
| [check-plugin-helpers.mjs](../scripts/check-plugin-helpers.mjs) | one function body in the code of two languages, or in a language's and in core, however the signature is written | in the vitest suite, no cargo |
| [generate-model.mjs](../scripts/generate-model.mjs) `--check` | generated code of the model that is behind the types; without `--check` it writes the code | in the vitest suite, no cargo |
| [ported-functions.mjs](../scripts/ported-functions.mjs) | a TypeScript function that changed since its Rust one was written, or is gone | by hand |
| [native-reader.test.ts](../src/extractors/plugins/shared/native-reader.test.ts) | a module that was built from other sources | in the vitest suite, no cargo |
| [check-native.mjs](../scripts/check-native.mjs) | a committed module that a fresh build does not match | in the workflow, after `build-native.mjs` |

The workflow is [native-readers.yml](../.github/workflows/native-readers.yml). It runs `check-rust.mjs`, builds the
modules again on Linux (the bytes may differ between systems, so it compares what both read from the Rust and Go
standard libraries), packs the CLI and runs it from the tarball.

## Building the modules

`node scripts/build-native.mjs` builds them and writes `native/<name>.wasm`. Run it after a change in a crate that a
module links and commit the modules with the sources. The `tree-sitter` runtime, the grammar crates, the compiler
([rust-toolchain.toml](rust-toolchain.toml)) and the wasi-sdk are pinned, and source paths are remapped, so a module holds
no local path and two builds on one system give the same bytes.

Each module carries the hash of its own sources (`sourcesHash`): the crates it links, their pinned packages, the
workspace settings that reach them, the compiler and the build script. A crate or a dependency that it does not link
changes neither its hash nor its bytes, and neither does `[workspace.metadata]`. One exception asks for a rebuild that
gives the same code: a crate that turns on an optional dependency of a package the module links, which `Cargo.lock` then
lists for both. The build fails when the compiler read a file the hash leaves out.

A change of what a reader emits also bumps the `READER_VERSION` of its crate and the TypeScript constant that is compared
with it: a module of another version is refused.

## Adding a crate

- Add it to `members` in [Cargo.toml](Cargo.toml), and to `[workspace.metadata.languages]` when it holds a language's code.
- A new dependency that is linked brings its licence text: `node scripts/check-licences.mjs --write`.
- A new module also goes in `NATIVE_READERS`, and [smoke-tarball.mjs](../scripts/smoke-tarball.mjs) reads one file with each.
