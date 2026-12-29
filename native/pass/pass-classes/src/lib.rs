//! Which class of the project a supertype means, for the passes behind the linker. They run on what it left: its [`Cx`], with
//! the patches that it put beside the facts.
//!
//! [`ClassIndex`] answers `ClassIndex.resolve` of `src/types/project.ts`. What a class inherits, and who inherits from it
//! (`supertypes`, `ancestors`, `descendants`), is not here yet.

mod class_index;
mod import_index;
mod type_resolver;

pub use class_index::{ClassIndex, ClassRef};
pub use import_index::ImportIndex;
pub use type_resolver::{TypeOptions, TypeResolver};
