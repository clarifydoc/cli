mod aliases;
mod declared_modules;
mod imported;
mod members;
mod names;
mod namespaced;
mod passed_names;
mod read_names;
mod receivers;
mod stars;
mod submodules;
mod template_calls;
mod type_reference;

use crate::tables::PackageProject;
use crate::tests::{fields, with_tables, Given, BY_PATH, PATH_HOOKS};
use crate::Cx;
use model::PackageEcosystem;

/// Asks about files whose language takes its packages from one registry, where the sub-project `kit` is `club-kit`.
fn with_a_package(more: &str, files: &[(&str, &str)], ask: impl FnOnce(Cx)) {
    let stated = fields(&[BY_PATH, r#""packageEcosystems":["npm"]"#, more]);
    with_tables(
        Given::of(&PATH_HOOKS, &stated, files),
        |run, tables| {
            let row = PackageProject { key: run.texts.keep("club-kit"), project: run.texts.keep("kit") };
            tables.package_projects.set(PackageEcosystem::Npm, vec![row]);
        },
        ask,
    );
}
