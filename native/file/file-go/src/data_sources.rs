//! Where a file reads and writes data: `src/extractors/plugins/go/data-sources.ts`. Not written yet: no file does.

use file_program::DataSource;

use crate::functions::GoFunction;
use crate::text::Text;

/// The requests, statements and messages of a file (`extractGoDataSources`), in the order in which the TypeScript finds them.
/// `functions` are those of `goFunctions`.
pub fn sources<'t>(_text: &Text<'t>, _functions: &[GoFunction<'t>]) -> Vec<DataSource<'t>> {
    Vec::new()
}
