//! What a component hands to the component of a tag: events, functions in props, slots and what it provides.

pub mod component_emit;
pub mod loop_item_callback;
mod markup;
mod modules;
pub mod prop_callback;
pub mod provide_inject;
pub mod renders;
mod scripts;
pub mod slot_scope;

use js_regex::js_regex;
use link_api::{Run, Text};
use model::Str;

/// The name of the function that an attribute of a tag holds in itself (`@save="page.set(1); reload()"`): it has none in the source, and
/// is kept under its place, `<ClubDialog@save@12>`.
// port: src/extractors/plugins/javascript/markup-calls.ts#propFunctionName@69856e9adec0
fn attribute_function(run: &Run, component: Str, event: Str, line: u32) -> Text {
    run.texts.keep(&["<", run.text(component), run.text(event), "@", &line.to_string(), ">"].concat())
}

/// Whether a text is one name of JavaScript.
fn is_script_name(text: &str) -> bool {
    js_regex!(r"^[A-Za-z_$][\w$]*$").test(text)
}
