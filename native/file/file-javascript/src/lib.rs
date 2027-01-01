//! JavaScript and TypeScript (`src/extractors/plugins/javascript/`), component files among them.
//!
//! [`analysis`] reads a file step after step. Each step is a file here with the name of the one in TypeScript, and is given the
//! [`index::Index`] of the file it reads.
//!
//! Three grammars read them: `javascript` for a text in JavaScript, with JSX in it or without, `tsx` for one in TypeScript in
//! a file with the ending of JSX, and `typescript` for every other. Their kinds and fields have one numbering here
//! ([`file_tree::Family`]), so an extractor names a kind once and walks all three trees:
//!
//! ```text
//! file_tree::kinds! { file_javascript::family(); kinds: class_body, jsx_element; fields: body, name; }
//! ```

// The modules are `pub` for the size of the functions: of private ones the compiler makes single functions of more than the
// 60,000 bytes a module may hold (`scripts/lib/largest-function.mjs`).
pub mod analysis;
pub mod angular_template;
pub mod angularjs;
pub mod anonymous_scopes;
pub mod apex_imports;
pub mod app_mounts;
pub mod arg_origins;
pub mod assigned_members;
pub mod astro_hooks;
pub mod astro_sfc;
pub mod attribute_reads;
pub mod aura_controllers;
pub mod block_scope;
pub mod bound_listeners;
pub mod browser_navigations;
pub mod bundles;
pub mod bus_events;
pub mod call_hooks;
pub mod call_verb;
pub mod cdk_resources;
pub mod commonjs_exports;
pub mod complexities;
pub mod component_subscriptions;
pub mod component_tree;
pub mod components;
pub mod contract_calls;
pub mod contract_handlers;
pub mod convex_data;
pub mod data_mutations;
pub mod data_sources;
pub mod descriptor_values;
pub mod destructured_params;
pub mod dev_proxies;
pub mod di;
pub mod di_bindings;
pub mod dispatch_map_props;
pub mod dispatch_maps;
pub mod documentation;
pub mod dom_bindings;
pub mod dynamic_components;
pub mod dynamodb;
pub mod element_requests;
pub mod element_types;
pub mod entities;
pub mod entry_points;
pub mod events;
pub mod expected_response;
pub mod file_path_reads;
pub mod functions_classes;
pub mod generated_clients;
pub mod global_members;
pub mod held_functions;
pub mod html_elements;
pub mod html_escapes;
pub mod http_clients;
pub mod iife_locals;
pub mod import_type_args;
pub mod imports_exports;
pub mod index;
pub mod instantiations;
pub mod interactive_elements;
pub mod jsdoc;
pub mod jsx;
pub mod kubb;
pub mod library_callbacks;
pub mod literal_spans;
pub mod load_time;
pub mod loaded_members;
pub mod markdown_pages;
pub mod markup_calls;
pub mod markup_expressions;
pub mod member_effects;
pub mod member_values;
mod mentions;
pub mod module_names;
pub mod module_values;
pub mod name_binding;
mod narrowing;
pub mod nearer_binding;
pub mod node_utils;
pub mod only_called;
pub mod option_callbacks;
pub mod own_names;
pub mod packages;
pub mod path_arg_calls;
pub mod path_references;
mod per_node;
pub mod prepare;
pub mod prop_bindings;
pub mod prop_flows;
pub mod provide_inject;
pub mod reactive_cells;
pub mod reactive_triggers;
pub mod records;
pub mod request_access;
pub mod response_reads;
pub mod responses;
pub mod routes;
pub mod rxjs_subjects;
pub mod security_rules;
pub mod server_listens;
pub mod service_config;
pub mod shared;
pub mod signal_receivers;
pub mod store_watch;
pub mod string_constants;
pub mod sub_components;
pub mod subject_flows;
pub mod svelte_hooks;
pub mod svelte_sfc;
mod syntax;
pub mod taint;
pub mod template_escapes;
pub mod template_refs;
pub mod template_scopes;
pub mod template_tags;
pub mod template_targets;
pub mod template_tree;
pub mod test_cases;
pub mod test_mocks;
pub mod test_names;
#[cfg(test)]
mod testkit;
pub mod translation_files;
pub mod type_aliases;
pub mod type_binders;
pub mod type_references;
pub mod url_expr;
pub mod value_capture;
pub mod value_flow;
pub mod variable_aliases;
pub mod vue_declarations;
pub mod vue_elements;
pub mod vue_hooks;
pub mod vue_macros;
pub mod vue_sfc;
pub mod vuex;
pub mod vuex_factories;
pub mod web_components;
pub mod wrapped_functions;
pub mod zod_schemas;

use std::sync::LazyLock;

use file_core::Spec;
use file_module::{Language, Open};
use file_tree::{Family, Tree};

/// A grammar, as its place in the family.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Grammar {
    /// The first, because it has the most names: only `type_assertion` and a few of JavaScript's are not among them.
    Tsx,
    TypeScript,
    JavaScript,
}

impl Grammar {
    /// The grammar that reads the text of a file. The language is that of the text: a component file whose script says no
    /// language is one in JavaScript. The path is that of the file, for a component file too.
    // port: src/parsers/parser-manager.ts#resolveGrammarKey@489daa3e7f2a
    // port: src/extractors/plugins/javascript/manifest.ts#typescriptManifest.keyForFile@174b62ae0e8c
    pub fn of(language: &str, path: &str) -> Self {
        if language == "javascript" {
            Grammar::JavaScript
        } else if path.ends_with(".tsx") || path.ends_with(".jsx") {
            Grammar::Tsx
        } else {
            Grammar::TypeScript
        }
    }
}

/// The three grammars with one numbering of their kinds and fields.
pub fn family() -> &'static Family {
    static FAMILY: LazyLock<Family> = LazyLock::new(|| Family::of(&[tsx_grammar::LANGUAGE, typescript_grammar::LANGUAGE, javascript_grammar::LANGUAGE]));
    &FAMILY
}

/// The tree of a text, or why there is none. The text is the one that TypeScript hands to its grammar: for a component file
/// what `preprocess` leaves of it.
pub fn read(grammar: Grammar, text: &str) -> Result<Tree<'_>, String> {
    family().read(grammar as usize, text)
}

pub const LANGUAGES: [Language; 2] = [("typescript", &SCRIPT), ("javascript", &SCRIPT)];

const SCRIPT: Spec = Spec {
    read: Some(analysis::analysis),
    names_test: test_names::names_test,
    test_folder_counts: test_names::test_folder_counts,
    search: security_rules::search,
    ..Spec::NONE
};

/// The reader of the module.
#[no_mangle]
pub extern "C" fn reader_open() -> *mut Open {
    Open::of(LANGUAGES)
}

#[cfg(test)]
mod tests;
