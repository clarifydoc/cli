//! What a language finds in a tree. The texts are parts of the file's own where they can be.

use file_core::{CallList, DataSource, Function, Import};

/// What a language finds, each list in the order of the text.
#[derive(Default)]
pub struct Found<'t> {
    pub imports: Vec<Import<'t>>,
    pub functions: Vec<Function<'t>>,
    /// The calls outside of every function.
    pub outside: CallList<'t>,
    pub sources: Vec<DataSource<'t>>,
    /// Why the file cannot be read here. TypeScript reads it then.
    pub failed: Option<&'static str>,
}
