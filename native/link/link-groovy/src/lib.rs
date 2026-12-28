//! What the Groovy plugin gives the linker.

mod overload_keys;

use link_api::{CallHooks, Hooks};
use link_shared::jvm_library_ancestors;

pub static HOOKS: Hooks = Hooks {
    calls: &CallHooks { overload_type_key: Some(overload_keys::overload_type_key), library_ancestors: Some(jvm_library_ancestors), ..CallHooks::NONE },
    bean_property_reads: Some(getters_of),
    ..Hooks::NONE
};

/// `file.absoluteFile` runs `getAbsoluteFile()`, or `isAbsoluteFile()` for a boolean, where the class has no such field.
// port: src/extractors/plugins/groovy/manifest.ts#groovyManifest.beanPropertyReads@9de7df35874b
fn getters_of(property: &str) -> Vec<String> {
    let mut rest = property.chars();
    let Some(first) = rest.next() else { return Vec::new() };
    // JavaScript takes half of a letter outside its 16 bits, which has no upper case.
    let upper = if first.len_utf16() == 1 { first.to_uppercase().to_string() } else { first.to_string() };
    ["get", "is"].map(|verb| format!("{verb}{upper}{}", rest.as_str())).into()
}
