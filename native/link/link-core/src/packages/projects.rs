//! What a sub-project states for all of its files.

use crate::tables::PackageProject;
use crate::{Cx, Res};
use link_api::{NumberTable, Run, Text};
use model::{List, PackageEcosystem, Str, SubProject};

/// What a build states for a sub-project, by its id (`implicitImports`, `rootNamespaces`). One that states nothing has no
/// row.
pub(crate) fn stated_by_project(run: &Run, stated: impl Fn(&SubProject) -> Option<List<Str>>) -> NumberTable<Text, Box<[Text]>> {
    let mut by_project = NumberTable::default();
    for project in run.facts().sub_projects {
        if let Some(names) = stated(project).filter(|names| !names.is_empty()) {
            by_project.set(project.id.into(), names.of(run.model()).iter().map(|name| Text::from(*name)).collect());
        }
    }
    by_project
}

/// `declaredReferenceClosure`: the sub-projects that one references, directly and through others.
pub(crate) fn declared_reference_closure(_cx: Cx) -> Res<NumberTable<Text, NumberTable<Text, ()>>> {
    outside!(8176)
}

/// `buildPackageProjectIndex`
pub(crate) fn package_projects(_cx: Cx) -> Res<NumberTable<PackageEcosystem, Vec<PackageProject>>> {
    outside!(8129)
}
