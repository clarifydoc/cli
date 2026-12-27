//! What an import means: the tables and the answers of `crate::packages`, and the patches.

use super::lines::{alone, list, pair, texts, Record};
use super::{told, Asked};
use crate::{Cx, Res};
use link_api::{NumberTable, Patch, Run, Text};
use model::Key;

pub(super) fn lines(cx: Cx, name: &str) -> Option<String> {
    let Cx { run, tables, .. } = cx;
    Some(match name {
        "declaredReferences" => {
            let line = |(project, referenced): &(Text, NumberTable<Text, ()>)| {
                pair(run.texts.get(*project), |line| texts(run, line, referenced.rows().iter().map(|(project, ())| *project)))
            };
            tables.declared_references.rows().iter().map(line).collect()
        }
        "implicitImports" => stated_by_project(run, &tables.implicit_imports),
        "packageProjects" => {
            let project = |of: &crate::PackageProject| Record::new(run).text("key", of.key).text("projectId", of.project);
            let registries = tables.package_projects.rows().iter();
            registries.map(|(registry, projects)| pair(registry.text(run.model()), |line| list(line, projects, |line, of| project(of).write(line)))).collect()
        }
        "patches" => tables.patches.iter().map(|patch| alone(|line| patched(run, patch).write(line))).collect(),
        "rootNamespaces" => stated_by_project(run, &tables.root_namespaces),
        _ => return None,
    })
}

fn stated_by_project(run: &Run, table: &NumberTable<Text, Box<[Text]>>) -> String {
    table.rows().iter().map(|(project, names)| pair(run.texts.get(*project), |line| texts(run, line, names.iter().copied()))).collect()
}

fn patched<'r, 'm>(run: &'r Run<'m>, patch: &Patch) -> Record<'r, 'm> {
    let record = Record::new(run);
    match patch {
        Patch::Import { file, import, specifiers } => {
            record.file("file", *file).number("import", *import).with("specifiers", |line| texts(run, line, specifiers.iter().copied()))
        }
        Patch::Class { file, class, name, namespace } => record.file("file", *file).number("class", *class).text("name", *name).text("namespace", *namespace),
    }
}

pub(super) fn answer(cx: Cx, question: &str, asked: Asked) -> Option<Res<String>> {
    let Cx { run, tables, .. } = cx;
    let directory = &tables.import_directory;
    Some(match question {
        "importDirectory" => directory.of(cx, asked.text(0), asked.file(1)).map(|found| text_or_null(run, found)),
        "importDirectory.certain" => directory.certain(cx, asked.text(0), asked.file(1)).map(|found| told(found, |found| text_or_null(run, Some(found)))),
        "importDirectory.exact" => directory.exact(cx, asked.text(0), asked.file(1)).map(|found| told(found, |found| text_or_null(run, Some(found)))),
        "importReach" => tables.name_scope.reach.of(cx, asked.file(0)).map(|reached| match reached {
            Some(files) => {
                let mut places: Vec<usize> = files.iter().map(|file| file.index()).collect();
                places.sort_unstable();
                super::lines::json(|line| list(line, places, |line, place| line.whole(place as i64)))
            }
            None => "null".to_string(),
        }),
        "libraryImport" => {
            let file = asked.file(0);
            let import = &run.analysis(file).imports.of(run.model())[asked.number(1) as usize];
            tables.name_scope.library.binds(cx, file, import.source.into(), run.texts.keep(asked.text(2))).map(|binds| binds.to_string())
        }
        _ => return None,
    })
}

fn text_or_null(run: &Run, text: Option<Text>) -> String {
    super::lines::json(|line| match text {
        Some(text) => line.text(run.texts.get(text)),
        None => line.null(),
    })
}

#[cfg(test)]
mod tests {
    use crate::tests::{with_tables, Given};
    use crate::{answer, table_lines, PackageProject};
    use link_api::{NumberTable, Patch};
    use model::PackageEcosystem;

    #[test]
    fn a_patch_is_told_by_the_place_of_its_record() {
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let [kit, club] = ["Kit", "Club"].map(|name| run.texts.keep(name));
            let file = run.files()[0].file_path;
            tables.patches = vec![Patch::Import { file, import: 2, specifiers: vec![kit, club] }, Patch::Class { file, class: 1, name: kit, namespace: club }];
        };
        with_tables(Given { files: &[("club.go", "")], ..Given::default() }, add, |cx| {
            let rows = [r#"{"file":"club.go","import":2,"specifiers":["Kit","Club"]}"#, r#"{"class":1,"file":"club.go","name":"Kit","namespace":"Club"}"#];
            assert_eq!(table_lines(cx, "patches").unwrap().lines().collect::<Vec<_>>(), rows);
        });
    }

    #[test]
    fn a_project_has_what_it_references_and_a_registry_its_projects() {
        let add = |run: &link_api::Run, tables: &mut crate::Tables| {
            let [club, stadium] = ["club", "stadium"].map(|name| run.texts.keep(name));
            let mut referenced = NumberTable::default();
            referenced.set(stadium, ());
            tables.declared_references.set(club, referenced);
            tables.package_projects.set(PackageEcosystem::Go, vec![PackageProject { key: stadium, project: club }]);
            tables.root_namespaces.set(club, Box::new([stadium]));
        };
        with_tables(Given::default(), add, |cx| {
            let told = ["declaredReferences", "packageProjects", "rootNamespaces", "implicitImports"].map(|name| table_lines(cx, name).unwrap());
            let rows = ["[\"club\",[\"stadium\"]]\n", "[\"go\",[{\"key\":\"stadium\",\"projectId\":\"club\"}]]\n", "[\"club\",[\"stadium\"]]\n", ""];
            assert_eq!(told, rows);
        });
    }

    #[test]
    fn a_question_that_nobody_knows_has_no_answer() {
        with_tables(
            Given { files: &[("kits/club.go", "")], ..Given::default() },
            |_, _| (),
            |cx| {
                let asked = |question| answer(cx, question, &[Some("cup/kits"), Some("kits/club.go")]);
                assert_eq!(asked("importDirectory"), Some(Ok("\"kits\"".to_string())));
                assert_eq!(asked("importDirectory.exact"), Some(Ok("undefined".to_string())));
                assert_eq!(asked("importDirectory.best"), None);
            },
        );
    }
}
