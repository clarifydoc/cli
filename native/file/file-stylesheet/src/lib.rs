//! Stylesheets with code in them: SCSS, Sass (indented) and Less (`src/extractors/plugins/stylesheet/`). Their mixins and
//! functions are the functions of a file, `@include` and the calls of a mixin its calls, `@use`, `@forward` and `@import`
//! its imports.

mod builtins;
mod less;
mod sass;
mod values;

use file_core::Spec;

/// The languages of this crate by their names in an analysis.
pub const LANGUAGES: [(&str, &Spec); 3] = [("scss", &sass::SCSS), ("sass", &sass::SASS), ("less", &less::LESS)];

#[cfg(test)]
mod tests;
