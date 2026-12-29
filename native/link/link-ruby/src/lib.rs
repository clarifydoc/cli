//! What the Ruby plugin gives the linker.

mod autoload;
mod constants;
pub mod dispatch;
mod packages;
mod require_paths;

use link_api::{Hooks, Lexical, PackageRules};
use model::PackageEcosystem;

const CONSTANTS: Lexical = Lexical { path_of: Some(constants::path_of), nesting: Some(constants::nesting) };

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Rubygems, import_key: packages::import_key }],
    resolve_import: Some(require_paths::resolve_import),
    autoloaded_files: Some(autoload::autoloaded_files),
    type_named_by_receiver: Some(autoload::type_named_by_receiver),
    lexical_constants: &CONSTANTS,
    ..Hooks::NONE
};
