//! What a language gives the linker, and what the linker gives it back. The linker and every language depend on this
//! crate; it names no language.
//!
//! A language is a [`Hooks`]: the functions of its TypeScript plugin that are ported. Which ones the plugin has says the
//! plugin table. The linker asks through the [`Run`], which knows both and counts what no Rust function answered:
//! `run.ask(language).resolve_import()?`.

mod bindings;
mod context;
mod hooks;
mod memo;
mod numbers;
mod packages;
mod patches;
mod rows;
mod run;
mod shared;
mod stop;
mod texts;

pub use context::{ImportCx, NamedImport};
pub use hooks::*;
pub use memo::{once_or_try, Cached, Memo, PerFile};
pub use numbers::{ByText, NumberHasher, NumberMap, NumberSet, NumberTable, TextBits};
pub use packages::{Importable, Package};
pub use patches::{Patch, Patches, Specifiers};
pub use rows::Rows;
pub use run::{no_plugin_facts, shared_plugin_facts, Run, RunFacts};
pub use shared::Shared;
pub use stop::{Line, Res, Stop};
pub use texts::{is_said, Text, Texts};
