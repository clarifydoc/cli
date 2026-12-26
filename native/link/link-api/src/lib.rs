//! What a language gives the linker, and what the linker gives it back. The linker and every language depend on this
//! crate; it names no language.
//!
//! A language is a [`Hooks`]: for each function the TypeScript plugin may have, whether it has none, has one that is not
//! ported, or is here. The linker asks through the [`Run`], which counts what no Rust function answered:
//! `run.ask(language).resolve_import()?`.

mod context;
mod facts;
mod hooks;
mod memo;
mod run;
mod texts;

pub use context::{ImportCx, NamedImport};
pub use facts::{LanguageFacts, Pattern, PluginFacts};
pub use hooks::*;
pub use memo::Memo;
pub use run::{Package, Run, RunFacts};
pub use texts::{Text, Texts};
