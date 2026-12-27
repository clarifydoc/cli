//! What a sub-project states for all of its files.

use crate::tables::PackageProject;
use crate::{Cx, Res};
use link_api::{NumberMap, NumberTable, Run, Text};
use model::{said, FileAnalysis, FileId, Language, List, PackageEcosystem, Str, SubProject};
use std::cell::OnceCell;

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

/// The sub-projects that one references (`SubProject.references`), directly and through others, by its id. Itself is not among
/// them, and one that references none has no row.
// port: src/core/symbol-linker.ts#declaredReferenceClosure@905a9d3baa41
pub(crate) fn declared_reference_closure(cx: Cx) -> Res<NumberTable<Text, NumberTable<Text, ()>>> {
    let model = cx.run.model();
    let mut direct: NumberTable<Text, Vec<Text>> = NumberTable::default();
    for project in cx.run.facts().sub_projects {
        let references = project.references.unwrap_or_default().of(model);
        if !references.is_empty() {
            direct.set(project.id.into(), references.iter().map(|reference| reference.project.into()).collect());
        }
    }
    let mut closure = NumberTable::default();
    for (id, references) in direct.rows() {
        let (mut seen, mut left) = (NumberTable::default(), references.clone());
        while let Some(next) = left.pop() {
            if next != *id && seen.get(next).is_none() {
                seen.set(next, ());
                left.extend(direct.get(next).into_iter().flatten());
            }
        }
        if !seen.is_empty() {
            closure.set(*id, seen);
        }
    }
    Ok(closure)
}

/// By the registry, the key of the package that a sub-project is, with its id: an import of the package leads there.
// port: src/core/symbol-linker.ts#buildPackageProjectIndex@b3f5a88aa7fd
pub(crate) fn package_projects(cx: Cx) -> Res<NumberTable<PackageEcosystem, Vec<PackageProject>>> {
    let mut index: NumberTable<PackageEcosystem, Vec<PackageProject>> = NumberTable::default();
    for project in cx.run.facts().sub_projects {
        let (Some(name), Some(ecosystem)) = (said(project.package_name), project.package_ecosystem) else { continue };
        let row = PackageProject { key: cx.tables.package_keys.of(cx, ecosystem, cx.run.text(name))?, project: project.id.into() };
        match index.get_mut(ecosystem) {
            Some(projects) => projects.push(row),
            None => index.set(ecosystem, vec![row]),
        }
    }
    Ok(index)
}

/// The imports that no line of a file says, made when somebody first asks.
#[derive(Default)]
pub(super) struct Wide {
    by_project: OnceCell<NumberMap<Text, Vec<Text>>>,
    unbuilt: OnceCell<NumberMap<Language, Vec<Text>>>,
}

impl<'r> Cx<'r, '_> {
    /// What every file of the sub-project of this one imports without a line that says it: the imports that one of its files
    /// declares for all of them (`global using` of C#), then those of the build.
    // port: src/core/symbol-linker.ts#projectImportsOf@cfc867badd9a
    // port: src/core/symbol-linker.ts#projectImportsIn@bbe3c92ce050
    pub(crate) fn project_imports_of(self, file: FileId) -> Res<&'r [Text]> {
        let by_project = self.caches.packages.wide.by_project.get_or_init(|| {
            let mut imports = project_wide_imports_in(self.run);
            for (project, implicit) in self.tables.implicit_imports.rows() {
                imports.entry(*project).or_default().extend(implicit);
            }
            imports
        });
        Ok(by_project.get(&self.run.analysis(file).project_id.into()).map_or(&[], Vec::as_slice))
    }

    /// The imports for a whole sub-project in the files that no build of the language holds: the sub-project states no package
    /// of its registries (`Common/GlobalUsings.cs` beside the projects). Some build compiles such a file in. Which one is not
    /// known, so what it imports may be in scope in any file of the language.
    // port: src/core/symbol-linker.ts#projectWideImportsOfUnbuiltFiles@542e8cc8c985
    pub(super) fn imports_of_unbuilt_files(self, language: Language) -> &'r [Text] {
        let run = self.run;
        let unbuilt = self.caches.packages.wide.unbuilt.get_or_init(|| {
            let mut unbuilt: NumberMap<Language, Vec<Text>> = NumberMap::default();
            let mut roots: NumberMap<Language, Vec<&str>> = NumberMap::default();
            for file in run.files() {
                let mut wide = wide_imports_of(run, file).peekable();
                if wide.peek().is_none() {
                    continue;
                }
                let own = || run.packages_of(file.language).filter(|package| !package.external).map(|package| &*package.root).collect();
                let roots = roots.entry(file.language).or_insert_with(own);
                let path = run.path(file.file_path);
                let below = |root: &&str| root.is_empty() || path.strip_prefix(*root).is_some_and(|rest| rest.starts_with('/'));
                if !roots.iter().any(below) {
                    unbuilt.entry(file.language).or_default().extend(wide);
                }
            }
            unbuilt
        });
        unbuilt.get(&language).map_or(&[], Vec::as_slice)
    }
}

// port: src/core/symbol-linker.ts#projectWideImportsIn@b5bd6d08e67e
fn project_wide_imports_in(run: &Run) -> NumberMap<Text, Vec<Text>> {
    let mut by_project: NumberMap<Text, Vec<Text>> = NumberMap::default();
    for file in run.files() {
        for source in wide_imports_of(run, file) {
            by_project.entry(file.project_id.into()).or_default().push(source);
        }
    }
    by_project
}

fn wide_imports_of<'m>(run: &Run<'m>, file: &FileAnalysis) -> impl Iterator<Item = Text> + use<'m> {
    let model = run.model();
    file.imports.of(model).iter().filter(|import| import.project_wide(model).is_some()).map(|import| import.source.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{list, with_run, with_tables, Given};

    fn texts<'r>(cx: Cx<'r, '_>, names: &[Text]) -> Vec<&'r str> {
        names.iter().map(|name| cx.run.texts.get(*name)).collect()
    }

    #[test]
    fn a_sub_project_references_what_its_references_do() {
        let project = |id: &str, references: &[&str]| {
            let references: Vec<String> = references.iter().map(|project| format!(r#"{{"project":"{project}"}}"#)).collect();
            format!(r#"{{"id":"{id}","root":"{id}",{}}}"#, list("references", &references))
        };
        let projects = [
            project("app", &["league", "kit"]),
            project("league", &["cup"]),
            project("cup", &["league", "none"]),
            project("kit", &[]),
            project("alone", &["alone"]),
        ];
        with_run(Given { sub_projects: &format!("[{}]", projects.join(",")), ..Given::default() }, |cx| {
            let closure = declared_reference_closure(cx).unwrap();
            let of = |id: &str| {
                let mut found = closure.get(cx.name(id)).map(|rows| rows.rows().iter().map(|(id, ())| cx.run.texts.get(*id)).collect::<Vec<_>>());
                found.iter_mut().for_each(|found| found.sort_unstable());
                found
            };
            assert_eq!(of("app"), Some(vec!["cup", "kit", "league", "none"]));
            assert_eq!([of("league"), of("cup")], [Some(vec!["cup", "none"]), Some(vec!["league", "none"])], "a ring leaves out who asks");
            assert_eq!([of("kit"), of("alone"), of("none")], [None, None, None]);
        });
    }

    #[test]
    fn a_registry_lists_the_sub_projects_that_are_packages_of_it() {
        let projects = r#"[
            {"id":"a","root":"a","packageName":"League","packageEcosystem":"npm"},{"id":"b","root":"b","packageName":"Cup"},
            {"id":"c","root":"c","packageName":"","packageEcosystem":"npm"},{"id":"d","root":"d","packageEcosystem":"npm"},
            {"id":"e","root":"e","packageName":"club","packageEcosystem":"cargo"},{"id":"f","root":"f","packageName":"League","packageEcosystem":"npm"}
        ]"#;
        with_run(Given { sub_projects: projects, ..Given::default() }, |cx| {
            assert_eq!(package_projects(cx).map(|_| ()), Err(crate::Stop::Outside(("outside-packages", 31))), "no package has a key");
        });
        with_run(Given { sub_projects: r#"[{"id":"b","root":"b","packageName":"Cup"}]"#, ..Given::default() }, |cx| {
            assert!(package_projects(cx).unwrap().rows().is_empty());
        });
    }

    #[test]
    fn a_build_that_states_no_names_has_no_row() {
        let projects = r#"[{"id":"a","root":"a","implicitImports":["League","Cup"]},{"id":"b","root":"b","implicitImports":[]},{"id":"c","root":"c"}]"#;
        with_run(Given { sub_projects: projects, ..Given::default() }, |cx| {
            let stated = stated_by_project(cx.run, |project| project.implicit_imports);
            let rows: Vec<_> = stated.rows().iter().map(|(id, names)| (cx.run.texts.get(*id), texts(cx, names))).collect();
            assert_eq!(rows, [("a", vec!["League", "Cup"])]);
        });
    }

    #[test]
    fn a_file_imports_what_its_sub_project_does() {
        let using = |source: &str, more: &str| format!(r#"{{"source":"{source}"{more}}}"#);
        let wide = r#","projectWide":true"#;
        let of = |project: &str, imports: &[String]| format!(r#""projectId":"{project}",{}"#, list("imports", imports));
        let files = [
            ("league/a.cs", of("league", &[using("League.Kit", wide), using("Own", "")])),
            ("league/b.cs", of("league", &[using("League.Cup", wide)])),
            ("cup/a.cs", of("cup", &[])),
            ("shared/a.cs", of("root", &[using("Shared", wide), using("Bare", "")])),
            ("leagues/a.cs", of("root", &[using("Leagues", wide)])),
        ];
        let files = files.each_ref().map(|(path, holds)| (*path, holds.as_str()));
        let projects = r#"[
            {"id":"league","root":"league","packageName":"League","packageEcosystem":"nuget"},{"id":"cup","root":"cup"},
            {"id":"web","root":"shared","packageName":"web","packageEcosystem":"npm"}
        ]"#;
        let build = |run: &Run, tables: &mut crate::Tables| {
            let names = |names: &[&str]| names.iter().map(|name| run.texts.keep(name)).collect();
            tables.implicit_imports.set(run.texts.keep("league"), names(&["System"]));
            tables.implicit_imports.set(run.texts.keep("cup"), names(&["System", "System.Linq"]));
        };
        let given = Given { language: "csharp", stated: r#""packageEcosystems":["nuget"]"#, files: &files, sub_projects: projects, ..Given::default() };
        with_tables(given, build, |cx| {
            let of = |path: &str| texts(cx, cx.project_imports_of(cx.file_of(path)).unwrap());
            assert_eq!(of("league/a.cs"), ["League.Kit", "League.Cup", "System"], "those of the files stand before those of the build");
            assert_eq!([of("cup/a.cs"), of("shared/a.cs")], [vec!["System", "System.Linq"], vec!["Shared", "Leagues"]]);
            assert_eq!(texts(cx, cx.imports_of_unbuilt_files(Language::Csharp)), ["Shared", "Leagues"], "no package of the language lies around them");
            assert!(cx.imports_of_unbuilt_files(Language::Go).is_empty());
        });
    }

    #[test]
    fn a_package_at_the_root_builds_every_file() {
        let file = r#""imports":[{"source":"Shared","projectWide":true}]"#;
        let projects = r#"[{"id":"all","root":"","packageName":"All","packageEcosystem":"nuget"}]"#;
        let given =
            Given { language: "csharp", stated: r#""packageEcosystems":["nuget"]"#, files: &[("a.cs", file)], sub_projects: projects, ..Given::default() };
        with_run(given, |cx| assert!(cx.imports_of_unbuilt_files(Language::Csharp).is_empty()));
    }
}
