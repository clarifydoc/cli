//! What is made of a file before it is parsed: the script of a component, a text without what the grammar misreads.

use file_core::File;

use crate::index::Index;
use crate::records::Analysis;
use crate::{
    apex_imports, astro_hooks, aura_controllers, bundles, import_type_args, markdown_pages, rxjs_subjects, svelte_hooks, template_escapes, translation_files,
    vue_hooks,
};

/// What a preparation comes to. One that has nothing to do gives none.
pub enum Outcome<'t> {
    Read(Prepared<'t>),
    /// Nothing is read of the file, and why.
    Skip(String),
    /// These files of the project are needed first.
    Asks(Vec<String>),
}

/// The text that is parsed in the place of the file's own. What is left of that stays on its lines.
#[derive(Default)]
pub struct Prepared<'t> {
    pub text: String,
    /// `typescript` or `javascript`.
    pub language: &'static str,
    /// Whether the text is one of several in the file.
    pub embedded: bool,
    /// What is still to be done once the text is read, one after the other.
    pub finish: Vec<Finish<'t>>,
}

pub type Finish<'t> = Box<dyn FnOnce(&mut Analysis<'t>, &Index<'t>) + 't>;

impl<'t> Prepared<'t> {
    pub fn new(text: String, language: &'static str) -> Self {
        Prepared { text, language, ..Prepared::default() }
    }
}

/// Asks one preparation after the other: the first that has something to do is the one, and some add to it.
pub fn prepare<'t>(file: &File<'t>, language: &'static str) -> Option<Outcome<'t>> {
    let prepared = if language == "javascript" {
        aura_controllers::aura_script_preprocess(file)
            .or_else(|| bundles::bundle_preprocess(file))
            .or_else(|| template_escapes::template_escape_preprocess(file, language))
    } else {
        if let Some(translations) = translation_files::translation_file_preprocess(file) {
            return Some(translations);
        }
        let prepared = markdown_pages::markdown_pages_preprocess(file)
            .or_else(|| vue_hooks::vue_preprocess(file))
            .or_else(|| svelte_hooks::svelte_preprocess(file))
            .or_else(|| astro_hooks::astro_preprocess(file))
            .or_else(|| template_escapes::template_escape_preprocess(file, language));
        rxjs_subjects::with_subject_triggers(import_type_args::with_import_type_args(prepared, file, language), file, language)
    };
    vue_hooks::with_mixin_scope(apex_imports::with_wired_adapters(prepared, file, language), file, language)
}

/// A preparation with one more thing to do at the end. Without one, the file's own text is what is read; a file of which nothing
/// is read stays so.
pub fn then_finish<'t>(
    prepared: Option<Outcome<'t>>,
    file: &File<'t>,
    language: &'static str,
    finish: impl FnOnce(&mut Analysis<'t>, &Index<'t>) + 't,
) -> Option<Outcome<'t>> {
    let mut prepared = match prepared {
        Some(Outcome::Read(prepared)) => prepared,
        None => Prepared::new(file.text.to_string(), language),
        other => return other,
    };
    prepared.finish.push(Box::new(finish));
    Some(Outcome::Read(prepared))
}
