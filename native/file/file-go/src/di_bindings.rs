//! The types that a file gives out for an interface: `src/extractors/plugins/go/di-bindings.ts`. Not written yet: none.

use file_program::Binding;

use crate::text::Text;

/// `extractGoDiBindings`.
pub fn bindings<'t>(_text: &Text<'t>) -> Vec<Binding<'t>> {
    Vec::new()
}
