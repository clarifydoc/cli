//! The texts that the variables of a package hold: `src/extractors/plugins/go/module-values.ts`. Not written yet: none does.

use std::borrow::Cow;

use crate::text::Text;

/// The names and what each holds (`extractGoModuleValues`), in the order of a JavaScript object, without the secrets
/// (`dropSecretConstants`).
pub fn values<'t>(_text: &Text<'t>) -> Vec<(Cow<'t, str>, Cow<'t, str>)> {
    Vec::new()
}
