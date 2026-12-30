//! The types that a file gives to a Thrift processor: the part of `src/extractors/plugins/shared/thrift-handlers.ts` that
//! reads one file, for Go. Not written yet: no file has one.

use file_program::RouteFact;

use crate::text::Text;

/// `thriftHandlerFacts`, read from the lines without samples (`Text::served`).
pub fn facts<'t>(_text: &Text<'t>) -> Vec<RouteFact<'t>> {
    Vec::new()
}
