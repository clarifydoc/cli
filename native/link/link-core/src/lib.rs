//! The linker: which definition a call means. It names no language; what differs between languages it asks through the
//! [`link_api::Run`].
//!
//! One function here is one function of the TypeScript, under its name, and says which by a `// port:` mark. The tests in
//! it stand in the order of the TypeScript. What is not ported ends a question with a [`Stop`] and never with an answer.

#[macro_use]
mod context;
mod body;
mod classes;
mod dump;
mod groups;
mod imports;
#[cfg_attr(not(test), expect(dead_code, reason = "asked by the tables that are not ported"))]
mod languages;
mod link;
#[cfg_attr(not(test), expect(dead_code, reason = "asked by the tables that are not ported"))]
mod lookup;
#[cfg_attr(not(test), expect(dead_code, reason = "asked by the tables that are not ported"))]
mod markers;
mod name_set;
mod patches;
mod scopes;
mod shape;
mod tables;
#[cfg(test)]
mod tests;

pub(crate) use classes::MemberSide;
pub use context::{Caches, Cx, Res, Site, Stop};
pub use dump::table_lines;
pub use link::{Link, LinkForm};
pub use patches::with_patches;
pub use shape::{declared_leaf_names, family_holds_maps, DeclaredLeaves, MapFamilies};
pub use tables::*;
