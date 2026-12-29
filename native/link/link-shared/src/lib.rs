//! What core and the languages share of the ported linker: paths, and the resolution of an import by path rules. It names
//! no language. The endings of files come with the plugin table, but for two patterns that `link-scoring.ts` has itself.

mod builtin_types;
mod call_graph;
mod collection_element;
mod destructuring;
pub mod dispatch;
mod external;
mod file_path_map;
pub mod inflection;
mod jvm_library;
pub mod launch;
mod own_value;
mod paths;
pub mod posix;
mod reactive;
mod resolve_target;
pub mod services;
mod split_top_level;
mod stem_index;
mod test_files;
mod type_parser;
mod value_out;
pub mod written;

pub use builtin_types::is_builtin_type;
pub use call_graph::is_handed_on_name;
pub use collection_element::{collection_element, collection_element_text};
pub use destructuring::{destructured_array_props, destructured_props, destructured_rest, is_identifier};
pub use external::{has_own_import_rules, is_external_import_source, is_external_package, is_standard_import, names_package_of};
pub use file_path_map::{cut, FilePathMap};
pub use jvm_library::jvm_library_ancestors;
pub use own_value::own_value;
pub use paths::*;
pub use reactive::same_cell;
pub use split_top_level::{split_top_level, Split, Tail};
pub use stem_index::{stem_index, unique_other};
pub use test_files::{in_fixture_folder, is_test_file, is_test_or_story, is_test_support};
pub use type_parser::{library_receiver_type, owner_type_path, receiver_type_candidates, receiver_type_name, Joined};
pub use value_out::{IndexStep, ValueOutTables};
pub use written::awaited_type;

/// The one of the items; `None` for none and for several.
pub fn only<T>(items: impl IntoIterator<Item = T>) -> Option<T> {
    let mut items = items.into_iter();
    items.next().filter(|_| items.next().is_none())
}
