//! The fields that a statement filters on, and where their values come from: `addGoWhereFields` of
//! `src/extractors/plugins/go/arg-origins.ts`. Not written yet: no statement has one.

use file_program::DataSource;

use crate::functions::GoFunction;
use crate::text::Text;

/// Gives the statements among the sources of a file what they filter on.
pub fn add<'t>(_text: &Text<'t>, _functions: &[GoFunction<'t>], _sources: &mut [DataSource<'t>]) {}
