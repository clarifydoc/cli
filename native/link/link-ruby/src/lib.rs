//! What the Ruby plugin gives the linker.

mod constants;
mod packages;
mod require_paths;

use link_api::{Hooks, Lexical, PackageRules};
use model::PackageEcosystem;

const CONSTANTS: Lexical = Lexical { path_of: Some(constants::path_of), nesting: Some(constants::nesting) };

pub static HOOKS: Hooks = Hooks {
    packages: &[PackageRules { ecosystem: PackageEcosystem::Rubygems, import_key: packages::import_key }],
    resolve_import: Some(require_paths::resolve_import),
    lexical_constants: &CONSTANTS,
    ..Hooks::NONE
};
