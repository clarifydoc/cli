//! Which package a file and a name are of.

use super::names::head_of_type;
use super::FilesBy;
use crate::languages::{package_scoped, same_type_space};
use crate::visible::packages::project_of;
use crate::{Cx, Res};
use link_api::{Run, Text};
use link_shared::{dir_of, dir_with_slash};
use model::{says, FileId, Language};

/// The files that declare a type which is written behind its package (`packagedTypeFiles`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PackagedType {
    pub type_name: Text,
    pub files: Vec<FileId>,
}

/// Whether two files of one folder can be of one package: where both state one, it is the same.
// port: src/core/symbol-linker.ts#sameDirectoryPackage@0a6417cdbf7d
pub(crate) fn same_directory_package(run: &Run, a: FileId, b: FileId) -> bool {
    let clause = |file| run.analysis(file).package_clause(run.model()).filter(|clause| says(Some(*clause)));
    match [clause(a), clause(b)] {
        [Some(a), Some(b)] => a == b,
        _ => true,
    }
}

impl<'r> Cx<'r, '_> {
    /// The files that define the name, by the names of their definitions alone.
    // port: src/core/symbol-linker.ts#filesDefining@38a71e9711b5
    pub(crate) fn files_defining(self, name: Text) -> &'r [FileId] {
        let made = || {
            // A definition can come to a file after those of the files behind it.
            let mut place = vec![0; self.run.files().len()];
            for (at, file) in self.run.files().iter().enumerate() {
                place[file.file_path.index()] = at;
            }
            let mut rows: Vec<(FileId, Text)> = self.tables.symbols.definitions.own.rows().iter().map(|(key, _)| *key).collect();
            rows.sort_by_key(|(file, _)| place[file.index()]);
            let mut found = FilesBy::<Text>::default();
            rows.into_iter().for_each(|(file, name)| found.entry(name).or_default().push(file));
            found
        };
        self.caches.basics.files_by_symbol.get_or_init(made).get(&name).map_or(&[], Vec::as_slice)
    }

    /// Whether the path begins with a package of the project.
    // port: src/core/symbol-linker.ts#underProjectPackage@71375dce9780
    pub(crate) fn under_project_package(self, path: &str) -> bool {
        let (run, model) = (self.run, self.run.model());
        let stated = || run.files().iter().filter_map(|file| file.package_name(model).filter(|name| says(Some(*name)))).map(Text::from).collect();
        let packages = self.caches.basics.package_names.get_or_init(stated);
        let ends = std::iter::once(path.len()).chain(path.rmatch_indices('.').map(|(dot, _)| dot)).filter(|end| *end > 0);
        ends.filter_map(|end| run.texts.find(&path[..end])).any(|name| packages.contains(name))
    }

    /// The files that declare the last name of the path in the package before it, those of the file's own sub-project alone
    /// where there are such. `None` for a name without a package.
    // port: src/core/symbol-linker.ts#packagedTypeFiles@215b22f34e81
    pub(crate) fn packaged_type_files(self, file: FileId, qualified: &str) -> Option<PackagedType> {
        let (run, model) = (self.run, self.run.model());
        let (package, name) = qualified.rsplit_once('.').filter(|(package, _)| !package.is_empty())?;
        let type_name = run.texts.keep(name);
        let folder = package.replace('.', "/");
        let in_package = |holder: FileId| {
            dir_of(run.path(holder)).strip_suffix(&*folder).is_some_and(|before| before.is_empty() || before.ends_with('/'))
                || run.analysis(holder).package_name(model).is_some_and(|stated| run.text(stated) == package)
        };
        let declaring = self.tables.class_files.of(type_name).iter().copied();
        let mut files: Vec<FileId> = declaring.filter(|holder| in_package(*holder) && same_type_space(run, file, *holder)).collect();
        let is_own = |holder: &FileId| project_of(run, *holder) == project_of(run, file);
        if files.iter().any(is_own) {
            files.retain(is_own);
        }
        Some(PackagedType { type_name, files })
    }

    /// The files of the language in the folder (its path ends in `/`) that bind a name outside of every function.
    // port: src/core/symbol-linker.ts#bindingFilesIn@c69296e180c1
    pub(crate) fn binding_files_in(self, language: Language, folder: &str) -> &'r [FileId] {
        let run = self.run;
        let made = || {
            let mut found = FilesBy::<(Language, Text)>::default();
            let binding = run.files().iter().filter(|file| file.module_bindings(run.model()).is_some_and(|bindings| !bindings.is_empty()));
            for file in binding {
                let folder = run.texts.keep(dir_with_slash(run.path(file.file_path)));
                found.entry((file.language, folder)).or_default().push(file.file_path);
            }
            found
        };
        let found = self.caches.basics.binding_files.get_or_init(made);
        run.texts.find(folder).and_then(|folder| found.get(&(language, folder))).map_or(&[], Vec::as_slice)
    }

    /// Whether the text writes the type behind a package that the file imports from outside the project.
    // port: src/core/symbol-linker.ts#writtenThroughLibraryPackage@f0a74cc8d580
    pub(crate) fn written_through_library_package(self, written: &str, type_name: Text, file: FileId) -> Res<bool> {
        let run = self.run;
        if !package_scoped(run, run.language_of(file)) {
            return Ok(false);
        }
        let head = head_of_type(written, run.texts.get(type_name)).and_then(|head| run.texts.find(head));
        head.map_or(Ok(false), |head| self.head_names_foreign_package(file, head))
    }

    /// Whether a function of the language is written in a namespace.
    // port: src/core/symbol-linker.ts#hasFunctionNamespaces@6fd9cf12df79
    pub(crate) fn has_function_namespaces(self, language: Language) -> bool {
        let model = self.run.model();
        self.caches.basics.function_namespaces.get_or(language, || {
            let mut functions = self.run.files().iter().filter(|file| file.language == language).flat_map(|file| file.functions.of(model));
            functions.any(|function| says(function.namespace(model)))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{borrowed, class, classes, definition, function, import, imports, list, paths, with_run, with_tables, Given};
    use link_api::{Hooks, ImportedDirectory};

    #[test]
    fn two_packages_of_a_folder_are_stated() {
        let files = [("a.go", r#""packageClause":"club""#), ("b.go", r#""packageClause":"cup""#), ("c.go", ""), ("d.go", r#""packageClause":"club""#)];
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let same = |a, b| same_directory_package(cx.run, cx.file_of(a), cx.file_of(b));
            assert_eq!([same("a.go", "b.go"), same("a.go", "c.go"), same("a.go", "d.go")], [false, true, true]);
        });
    }

    #[test]
    fn a_name_leads_to_the_files_that_define_it() {
        let play = list("functions", &[function("play", [1, 2], "")]);
        let files = [("b.go", play.as_str()), ("a.go", ""), ("c.go", &play)];
        let add = |run: &Run, tables: &mut crate::Tables| {
            let play = run.texts.keep("play");
            tables.symbols.declare(run.file("a.go").unwrap(), play, definition(play, 9));
        };
        with_tables(Given { files: &files, ..Given::default() }, add, |cx| {
            assert_eq!(paths(cx, cx.files_defining(cx.name("play"))), ["b.go", "a.go", "c.go"], "in the order of the run");
            assert!(cx.files_defining(cx.name("rest")).is_empty());
        });
    }

    #[test]
    fn a_path_is_under_a_package_up_to_one_of_its_dots() {
        with_run(Given { files: &[("a.go", r#""packageName":"com.example.league""#), ("b.go", r#""packageName":"""#)], ..Given::default() }, |cx| {
            let under =
                ["com.example.league.Club.Kit", "com.example.league", "com.example", "com.example.leagues.Club", ""].map(|path| cx.under_project_package(path));
            assert_eq!(under, [true, true, false, false, false]);
        });
    }

    #[test]
    fn a_type_behind_its_package_is_one_of_the_folder_or_the_package() {
        let club = |more: &str| [classes(&[class("Club", [1, 2], &[], "")]), more.to_owned()].join(",");
        let files = [
            ("src/com/league/Club.go", club(r#""projectId":"b""#)),
            ("other/Club.go", club(r#""packageName":"com.league","projectId":"b""#)),
            ("app/com/league/Club.go", club(r#""projectId":"a""#)),
            ("xcom/league/Club.go", club(r#""projectId":"a""#)),
            ("main/a.go", r#""projectId":"a""#.to_owned()),
            ("main/c.go", r#""projectId":"c""#.to_owned()),
        ];
        with_run(Given { files: &borrowed(&files), ..Given::default() }, |cx| {
            let of =
                |file, path| cx.packaged_type_files(cx.file_of(file), path).map(|found| (cx.run.texts.get(found.type_name).to_owned(), paths(cx, found.files)));
            assert_eq!(of("main/a.go", "com.league.Club"), Some(("Club".into(), vec!["app/com/league/Club.go"])));
            assert_eq!(of("main/c.go", "com.league.Club").unwrap().1, ["src/com/league/Club.go", "other/Club.go", "app/com/league/Club.go"]);
            assert_eq!(of("main/a.go", "com.cup.Club"), Some(("Club".into(), vec![])));
            assert_eq!([of("main/a.go", "Club"), of("main/a.go", ".Club")], [None, None]);
        });
    }

    #[test]
    fn the_files_of_a_folder_that_bind_a_name() {
        let bound = r#""moduleBindings":[{"name":"team"}]"#;
        with_run(Given { files: &[("club/b.go", bound), ("club/a.go", bound), ("club/c.go", ""), ("a.go", bound)], ..Given::default() }, |cx| {
            let of = |language, folder| paths(cx, cx.binding_files_in(language, folder));
            assert_eq!([of(Language::Go, "club/"), of(Language::Go, ""), of(Language::Go, "cup/")], [vec!["club/b.go", "club/a.go"], vec!["a.go"], vec![]]);
            assert!(of(Language::Java, "club/").is_empty());
        });
    }

    #[test]
    fn a_type_of_a_library_is_written_behind_its_import() {
        let league = imports(&[import("github.com/kit/league", r#""specifiers":["league"]"#)]);
        static NOT_OURS: Hooks = Hooks { package_directory: Some(|_, _, _, _| ImportedDirectory::Outside), ..Hooks::NONE };
        let stated = r#""importsNameDirectories":true,"directoryScope":true,"has":{"packageDirectory":true}"#;
        for (stated, wanted) in [(stated, [true, false, false]), ("", [false; 3])] {
            with_run(Given { stated, hooks: &NOT_OURS, files: &[("a.go", &league)], ..Given::default() }, |cx| {
                let of = |written| cx.written_through_library_package(written, cx.name("Club"), cx.file_of("a.go"));
                assert_eq!(["*league.Club", "cup.Club", "league.Kit"].map(of), wanted.map(Ok));
            });
        }
    }

    #[test]
    fn a_language_writes_functions_in_namespaces() {
        let functions = |more| list("functions", &[function("play", [1, 2], more)]);
        for (more, wanted) in [(r#""namespace":"League""#, true), (r#""namespace":"""#, false), ("", false)] {
            with_run(Given { files: &[("a.go", &functions(more))], ..Given::default() }, |cx| {
                assert_eq!([Language::Go, Language::Java].map(|language| cx.has_function_namespaces(language)), [wanted, false]);
            });
        }
    }
}
