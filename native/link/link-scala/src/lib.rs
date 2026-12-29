//! What the Scala plugin gives the linker.

mod arg_kinds;
mod collection_element;
mod value_chains;

use link_api::{CallHooks, Hooks, ResultApplication};
use link_shared::jvm_library_ancestors;

pub static HOOKS: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(arg_kinds::overload_type_key),
        handed_arguments: Some(arg_kinds::handed_arguments),
        library_ancestors: Some(jvm_library_ancestors),
        library_member_result: Some(value_chains::library_member_result),
        result_application: &ResultApplication { never: Some(|written, _| arg_kinds::never_applied(written)), takes: Some(arg_kinds::result_takes) },
        ..CallHooks::NONE
    },
    collection_element_of: Some(collection_element::collection_element),
    type_named_by_receiver: Some(type_named_by_receiver),
    ..Hooks::NONE
};

/// The class that the name of a value states: a `clubGate` is a `ClubGate`.
fn type_named_by_receiver(receiver: &str) -> Option<String> {
    let (first, rest) = receiver.split_at_checked(1)?;
    let is_name = first.as_bytes()[0].is_ascii_lowercase() && !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_alphanumeric());
    is_name.then(|| first.to_ascii_uppercase() + rest)
}
