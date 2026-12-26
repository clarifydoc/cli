//! What core and the languages share of the ported linker: paths, and the resolution of an import by path rules. It names
//! no language. The endings of files come with the plugin table, but for two patterns that `link-scoring.ts` has itself.

mod call_graph;
mod external;
mod file_path_map;
mod paths;
pub mod posix;
mod resolve_target;

pub use call_graph::is_handed_on_name;
pub use external::{has_own_import_rules, is_external_package, is_standard_import};
pub use file_path_map::FilePathMap;
pub use paths::*;
