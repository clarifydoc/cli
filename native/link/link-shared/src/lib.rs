//! What core and the languages share of the ported linker: paths, and the resolution of an import by path rules. It names
//! no language and no ending of a file; those come with the plugin table.

mod external;
mod file_path_map;
mod paths;
pub mod posix;
mod resolve_target;

pub use external::{has_own_import_rules, is_external_package, is_standard_import};
pub use file_path_map::FilePathMap;
pub use paths::*;
