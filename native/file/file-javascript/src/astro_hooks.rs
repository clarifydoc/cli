//! Pages of Astro.

use file_core::File;

use crate::astro_sfc::{astro_assets, astro_code, AstroMarkup};
use crate::element_requests::{add_element_requests, keep_source_columns};
use crate::html_elements::html_interactive_elements;
use crate::markup_expressions::{mark_template_calls, template_lines, with_astro_expressions};
use crate::prepare::{Outcome, Prepared};
use crate::records::{Analysis, Call, Import};
use crate::svelte_hooks::{add_template_components, with_default_export};
use crate::vue_hooks::setup_function;
use crate::vue_sfc::Blanked;

/// A page of Astro is parsed as its code, its scripts and what its markup works out. The rest of the markup is added to the
/// analysis.
// port: src/extractors/plugins/javascript/astro-hooks.ts#astroPreprocess@c58baf7f7520
pub fn astro_preprocess<'t>(file: &File<'t>) -> Option<Outcome<'t>> {
    let raw = file.text;
    if !file.path.ends_with(".astro") {
        return None;
    }
    let mut text = Blanked::except_scripts(raw, &astro_code(raw));
    let code_only = text.written();
    with_astro_expressions(raw, &mut text);
    let mut prepared = Prepared::new(text.written(), "typescript");
    prepared.embedded = true;
    let lines = template_lines(&code_only, &prepared.text);
    prepared.finish.push(Box::new(move |analysis, _| {
        mark_template_calls(&mut analysis.functions, &lines);
        with_default_export(analysis);
        add_static_paths_call(analysis);
        for asset in astro_assets(raw) {
            if !analysis.imports.iter().any(|import| import.source == asset.path) {
                analysis.imports.push(Import { source: asset.path.into(), line: asset.line, ..Import::default() });
            }
        }
        let markup = AstroMarkup::of(raw);
        analysis.template = markup.tree();
        let markup: Vec<&str> = markup.text.split('\n').collect();
        let mut elements = html_interactive_elements(&markup);
        keep_source_columns(&mut elements, &markup, &raw.split('\n').collect::<Vec<_>>());
        analysis.elements.extend(elements);
        add_element_requests(analysis);
        add_template_components(analysis);
    }));
    Some(Outcome::Read(prepared))
}

/// `getStaticPaths` runs for its page when that is built, and nothing in the file calls it.
fn add_static_paths_call(analysis: &mut Analysis) {
    let paths = analysis.functions.iter().find(|function| function.name == "getStaticPaths");
    if let Some(line) = paths.map(|paths| paths.line) {
        setup_function(&mut analysis.functions).calls.push(Call { name: "getStaticPaths".into(), line, ..Call::default() });
    }
}
