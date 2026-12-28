//! What the Scala plugin gives the linker.

mod collection_element;

use link_api::Hooks;

pub static HOOKS: Hooks =
    Hooks { collection_element_of: Some(collection_element::collection_element), type_named_by_receiver: Some(type_named_by_receiver), ..Hooks::NONE };

/// The class that the name of a value states: a `clubGate` is a `ClubGate`.
fn type_named_by_receiver(receiver: &str) -> Option<String> {
    let (first, rest) = receiver.split_at_checked(1)?;
    let is_name = first.as_bytes()[0].is_ascii_lowercase() && !rest.is_empty() && rest.bytes().all(|byte| byte.is_ascii_alphanumeric());
    is_name.then(|| first.to_ascii_uppercase() + rest)
}
