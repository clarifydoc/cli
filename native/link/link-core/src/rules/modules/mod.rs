//! What a name means that an import, a module or a namespace brings.

mod aliases;
mod declared_modules;
mod function_names;
mod imported_projects;
mod members;
pub(super) mod memo;
pub(crate) mod namespaced;
mod passed_names;
mod read_names;
mod receivers;
mod scoped_imports;
mod stars;
mod submodules;
mod template_calls;
mod type_reference;
mod written_types;

pub(crate) use memo::{Cache, MembersOf};

#[cfg(test)]
mod tests;
