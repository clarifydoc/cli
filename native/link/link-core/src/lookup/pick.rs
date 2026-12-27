//! Which of several files that declare a name is meant (`src/core/definition-pick.ts`).

use crate::languages::{imports_share_scope, types_span_files};
use crate::lookup::evidence::{declares_evidence_name, evidence_full_name};
use crate::tables::{ClassAt, FilesByText};
use crate::{Cx, Res};
use link_api::Text;
use link_shared::dir_with_slash;
use model::{ClassInfo, FileId, Id};
use std::cell::OnceCell;
use std::cmp::{Ordering, Reverse};

/// Which files are left beside those that declare a type, for a type that others only add to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Keep {
    /// The declaring files; none where every file only adds to it.
    Declared,
    /// The declaring files, else all of them.
    All,
    /// The declaring files, and the others behind them.
    #[cfg_attr(not(test), expect(dead_code, reason = "asked by the builders that are not ported"))]
    PartsLast,
}

/// Each directory with its files.
pub(super) type Directories = OnceCell<FilesByText>;

/// How many directories the two paths have in common, from the first one on.
fn shared_directories(a: &str, b: &str) -> usize {
    let directories = |path: &'_ str| path.rfind('/').map_or(0, |end| path[..end].split('/').count());
    let both = a.split('/').zip(b.split('/')).take(directories(a).min(directories(b)));
    both.take_while(|(a, b)| a == b).count()
}

/// The one of the items whose file has the most directories in common with `near`; `None` for two that have as many.
// port: src/core/definition-pick.ts#closestByDir@91c78ef5f528
pub(crate) fn closest_by_dir<'i, 'p, T>(items: &'i [T], near: &str, path_of: impl Fn(&'i T) -> &'p str) -> Option<&'i T> {
    if let [one] = items {
        return Some(one);
    }
    let shared: Vec<usize> = items.iter().map(|item| shared_directories(path_of(item), near)).collect();
    let most = shared.iter().max()?;
    let mut closest = items.iter().zip(&shared).filter(|(_, count)| *count == most);
    closest.next().filter(|_| closest.next().is_none()).map(|(item, _)| item)
}

impl<'r> Cx<'r, '_> {
    /// The file of `files` whose class the file `near` means by the name ([`Self::pick_declared`]). `reaches` says whether
    /// `near` includes a file, where includes share a scope.
    pub(crate) fn pick_definition(
        self,
        name: Text,
        files: &[FileId],
        near: FileId,
        class_at: &ClassAt,
        reaches: Option<&dyn Fn(FileId) -> Res<bool>>,
    ) -> Res<Option<FileId>> {
        self.pick_declared(files, near, &|file| class_at.get(file, name).copied(), reaches)
    }

    /// The closest file of `files`, each of which declares the class of `declared` (`pickDefinition`).
    ///
    /// Where the closest are several files of one directory and a type of the language spans files, they are one type, and
    /// the declaration that says the most stands for it: with a base class, then with the most members.
    // port: src/core/definition-pick.ts#pickDefinition@e15615e43fc7
    pub(crate) fn pick_declared(
        self,
        files: &[FileId],
        near: FileId,
        declared: &dyn Fn(FileId) -> Option<Id<ClassInfo>>,
        reaches: Option<&dyn Fn(FileId) -> Res<bool>>,
    ) -> Res<Option<FileId>> {
        let run = self.run;
        if let [] | [_] = files {
            return Ok(files.first().copied());
        }
        // The own directory of the file goes before one below it.
        let directory = |file: FileId| dir_with_slash(run.path(file));
        let beside: Vec<FileId> = files.iter().copied().filter(|file| directory(*file) == directory(near)).collect();
        if !beside.is_empty() && beside.len() < files.len() {
            return self.pick_declared(&beside, near, declared, reaches);
        }
        let shared: Vec<usize> = files.iter().map(|file| shared_directories(run.path(*file), run.path(near))).collect();
        let most = shared.iter().max();
        let best: Vec<FileId> = files.iter().zip(&shared).filter(|(_, count)| Some(*count) == most).map(|(file, _)| *file).collect();
        let [first, others @ ..] = &best[..] else { return Ok(None) };
        if others.is_empty() {
            return Ok(Some(*first));
        }
        let is_one_type =
            others.iter().all(|file| directory(*file) == directory(*first)) && best.iter().all(|file| types_span_files(run, run.language_of(*file)));
        if !is_one_type {
            return Ok(None);
        }
        let class = |file: FileId| declared(file).map(|class| class.of(run.model()));
        // Where includes put declarations in scope a class is written once: a header and the file that defines its methods
        // are one type, two headers that each declare it are not.
        let declares = |file: &FileId| imports_share_scope(run, run.language_of(*file)) && class(*file).is_some_and(|class| class.extension.is_none());
        let written: Vec<FileId> = best.iter().copied().filter(declares).collect();
        if written.len() > 1 {
            if written.contains(&near) {
                return Ok(Some(near));
            }
            let mut reached = Vec::new();
            for file in written {
                if reaches.map_or(Ok(false), |reaches| reaches(file))? {
                    reached.push(file);
                }
            }
            return Ok(Some(reached).filter(|reached| reached.len() == 1).map(|reached| reached[0]));
        }
        let says = |file: FileId| {
            class(file)
                .map_or((false, 0, 0), |class| (class.extends.is_some_and(|base| !run.text(base).is_empty()), class.properties.len(), class.methods.len()))
        };
        let by_rank =
            |a: &FileId, b: &FileId| -> Ordering { Reverse(says(*a)).cmp(&Reverse(says(*b))).then_with(|| model::compare(run.path(*a), run.path(*b))) };
        Ok(best.iter().copied().min_by(by_rank))
    }

    /// Which of `files` hold the declaration of the type (`declarationCandidates`), and not only a part that adds to it. A
    /// file without the class counts as one.
    // port: src/core/symbol-linker.ts#declarationCandidates@0edafc8bb1d6
    pub(crate) fn declaration_candidates(self, class_at: &ClassAt, name: Text, files: &[FileId], keep: Keep) -> Res<Vec<FileId>> {
        let model = self.run.model();
        // A record that stands in for a type of another file and holds only methods is a part, but where every file is the
        // fallback it stays one of the candidates.
        let is_part = |file: &FileId| {
            let class = class_at.get(*file, name).map(|class| class.of(model));
            class.is_some_and(|class| class.extension.is_some() || (class.member_span_only(model).is_some() && keep != Keep::All))
        };
        let (parts, mut declared): (Vec<FileId>, Vec<FileId>) = files.iter().copied().partition(is_part);
        match keep {
            Keep::PartsLast => declared.extend(parts),
            Keep::All if declared.is_empty() => declared = parts,
            _ => {}
        }
        Ok(declared)
    }

    /// The files of `files` whose class has the name at the namespace path `path`, read as in the file at the line; 0 where
    /// the line is not known (`filesByTypePath`). None says that no class of the project has that path.
    // port: src/core/class-evidence.ts#filesByTypePath@2312a19bb56f
    pub(crate) fn files_by_type_path(self, file: FileId, separator: &str, path: &str, files: &[FileId], line: u32) -> Res<Vec<FileId>> {
        let run = self.run;
        // One character behind the separator's first, however long it is.
        let simple = path.rfind(separator).map_or(path, |at| path.get(at + 1..).unwrap_or("")).to_lowercase();
        let full = evidence_full_name(run, run.analysis(file), separator, path, line);
        let declares = |file: &FileId| declares_evidence_name(run, run.analysis(*file), separator, &simple, &full);
        Ok(files.iter().copied().filter(declares).collect())
    }

    /// Each directory with the `/` at its end and the files directly in it (`filesByDirectory`). Made once.
    // port: src/core/symbol-linker.ts#filesByDirectory@710353253a5a
    pub(crate) fn files_by_directory(self) -> Res<&'r FilesByText> {
        let run = self.run;
        Ok(self.caches.lookup.directories.get_or_init(|| {
            let mut directories = FilesByText::default();
            for file in run.files() {
                let directory = run.texts.keep(dir_with_slash(run.path(file.file_path)));
                match directories.get_mut(directory) {
                    Some(files) => files.push(file.file_path),
                    None => directories.set(directory, vec![file.file_path]),
                }
            }
            directories
        }))
    }

    /// Whether the code on the line means this class and no namesake of its file (`isHeldTwin`). The line of the class
    /// itself where the question names none.
    pub(crate) fn is_held_twin(self, file: FileId, class: Id<ClassInfo>, line: u32) -> Res<bool> {
        let first = self.run.analysis(file).classes.id(0).map_or(0, Id::index);
        Ok(self.twins(file).is_held_twin(self.run, (class.index() - first) as u32, line))
    }

    /// Whether an import of the file binds the name while its own classes of it are attributes of others
    /// (`nestedBesideImport`).
    pub(crate) fn nested_beside_import(self, file: FileId, name: Text) -> Res<bool> {
        Ok(self.twins(file).nested_beside_import(self.run, name))
    }
}

/// The names of the path in `written` that ends in `name`, that one alone where nothing in it does (`pathTo`). The first
/// such place counts, and there the longest path.
// port: src/core/twin-classes.ts#pathTo@342559bbc703
pub(crate) fn path_to<'w>(written: Option<&'w str>, name: &'w str) -> Res<Vec<&'w str>> {
    let written = written.unwrap_or("");
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let in_path = |c: char| is_word(c) || c == '.';
    // The path of names, each with its dot, that begins at the place and has `name` behind it.
    let path_from = |start: usize| {
        let mut ends = vec![start];
        let mut at = start;
        loop {
            let word = written[at..].find(|c| !is_word(c)).unwrap_or(written.len() - at);
            if word == 0 || !written[at + word..].starts_with('.') {
                break;
            }
            at += word + 1;
            ends.push(at);
        }
        let is_name = |end: &&usize| written[**end..].strip_prefix(name).is_some_and(|behind| !behind.starts_with(in_path));
        ends.iter().rev().find(is_name).map(|end| &written[start..*end])
    };
    let starts = written.char_indices().filter(|(_, c)| !in_path(*c)).map(|(at, c)| at + c.len_utf8());
    let path = [0].into_iter().filter(|_| !written.is_empty()).chain(starts).find_map(path_from);
    let mut names: Vec<&str> = path.and_then(|path| path.strip_suffix('.')).map_or_else(Vec::new, |path| path.split('.').collect());
    names.push(name);
    Ok(names)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{with_run, Given};

    fn paths<'r>(cx: Cx<'r, '_>, files: &[FileId]) -> Vec<&'r str> {
        files.iter().map(|file| cx.run.path(*file)).collect()
    }

    #[test]
    fn the_closest_file_has_the_most_directories_in_common() {
        let closest = |items: &[&'static str], near: &str| closest_by_dir(items, near, |path| *path).copied();
        let items = ["league/home/kit.go", "league/away/kit.go", "cup/kit.go"];
        assert_eq!(closest(&items, "league/away/deep/match.go"), Some("league/away/kit.go"));
        assert_eq!(closest(&items, "league/match.go"), None, "two have as many");
        assert_eq!(closest(&items[2..], "league/match.go"), Some("cup/kit.go"), "one is it, however far");
        assert_eq!(closest(&[], "a.go"), None);
        assert_eq!(closest(&["kit.go", "a/kit.go"], "b.go"), None, "a file at the top has none in common");
        assert_eq!(closest(&["a/b/kit.go", "a/kit.go"], "a/b"), None, "the name of a file is no directory");
    }

    const CLUB: &str = r#""classes":[{"name":"Club","line":1}]"#;
    const PART: &str = r#""classes":[{"name":"Club","line":1,"extension":true}]"#;

    /// Which of all files the last one means by `Club`.
    fn picked(stated: &str, files: &[(&str, &str)], reaches: Option<&str>) -> Option<String> {
        with_run(Given { files, stated, ..Given::default() }, |cx| {
            let ids: Vec<FileId> = cx.run.files().iter().map(|file| file.file_path).collect();
            let (near, files) = ids.split_last().unwrap();
            let reached = |file: FileId| Ok(Some(cx.run.path(file)) == reaches);
            let reached: &dyn Fn(FileId) -> Res<bool> = &reached;
            let found = cx.pick_definition(cx.name("Club"), files, *near, &cx.tables.class_at, reaches.map(|_| reached)).unwrap();
            found.map(|file| cx.run.path(file).to_string())
        })
    }

    #[test]
    fn a_name_means_the_class_of_the_closest_file() {
        let near = ("league/match.go", "");
        assert_eq!(picked("", &[near], None), None);
        assert_eq!(picked("", &[("cup/a.go", CLUB), near], None).as_deref(), Some("cup/a.go"));
        assert_eq!(picked("", &[("league/kits/a.go", CLUB), ("league/b.go", CLUB), near], None).as_deref(), Some("league/b.go"), "its own directory is first");
        assert_eq!(picked("", &[("league/kits/a.go", CLUB), ("cup/b.go", CLUB), near], None).as_deref(), Some("league/kits/a.go"));
        assert_eq!(picked("", &[("league/a.go", CLUB), ("league/b.go", CLUB), near], None), None);
        assert_eq!(picked("", &[("home/a.go", CLUB), ("away/b.go", CLUB), near], None), None);
    }

    #[test]
    fn of_the_files_of_one_type_the_richest_stands_for_it() {
        let spans = r#""typesSpanFiles":true"#;
        let based = r#""classes":[{"name":"Club","extends":"Side"}]"#;
        let rich = r#""classes":[{"name":"Club","properties":[{"name":"name"}],"methods":[{"name":"play","line":2}]}]"#;
        let of = |a: &str, b: &str| picked(spans, &[("cup/b.go", b), ("cup/a.go", a), ("league/match.go", "")], None);
        assert_eq!(of(rich, based).as_deref(), Some("cup/b.go"), "a base class says more than members");
        assert_eq!(of(rich, CLUB).as_deref(), Some("cup/a.go"));
        assert_eq!(of(CLUB, CLUB).as_deref(), Some("cup/a.go"), "the first path of two alike");
        assert_eq!(of(CLUB, "").as_deref(), Some("cup/a.go"));
        assert_eq!(picked(spans, &[("cup/b.go", rich), ("away/a.go", CLUB), ("league/match.go", "")], None), None, "two directories");
    }

    #[test]
    fn of_two_headers_the_one_that_is_included_is_meant() {
        let shared = r#""typesSpanFiles":true,"importsShareScope":true"#;
        let files = [("cup/a.h", CLUB), ("cup/b.h", CLUB), ("league/match.cc", "")];
        assert_eq!(picked(shared, &files, None), None);
        assert_eq!([Some("cup/b.h"), Some("none")].map(|reached| picked(shared, &files, reached)), [Some("cup/b.h".to_string()), None]);
        // A header and the file that only defines its methods are one type.
        assert_eq!(picked(shared, &[("cup/a.h", CLUB), ("cup/b.cc", PART), ("league/match.cc", "")], None).as_deref(), Some("cup/a.h"));
        with_run(Given { files: &files, stated: shared, ..Given::default() }, |cx| {
            let ids = [cx.file_of("cup/a.h"), cx.file_of("cup/b.h")];
            assert_eq!(cx.pick_definition(cx.name("Club"), &ids, ids[1], &cx.tables.class_at, None), Ok(Some(ids[1])), "its own is meant");
        });
    }

    #[test]
    fn a_part_is_no_declaration_of_the_type() {
        let stub = r#""classes":[{"name":"Club","line":1,"memberSpanOnly":true}]"#;
        let files = [("a.go", PART), ("b.go", CLUB), ("c.go", stub), ("d.go", "")];
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let of = |files: &[&str], keep| {
                let files: Vec<FileId> = files.iter().map(|path| cx.file_of(path)).collect();
                paths(cx, &cx.declaration_candidates(&cx.tables.class_at, cx.name("Club"), &files, keep).unwrap())
            };
            let all = ["a.go", "b.go", "c.go", "d.go"];
            assert_eq!(
                [Keep::Declared, Keep::PartsLast, Keep::All].map(|keep| of(&all, keep)),
                [vec!["b.go", "d.go"], vec!["b.go", "d.go", "a.go", "c.go"], vec!["b.go", "c.go", "d.go"]]
            );
            assert_eq!([Keep::Declared, Keep::PartsLast, Keep::All].map(|keep| of(&["a.go"], keep)), [vec![], vec!["a.go"], vec!["a.go"]]);
        });
    }

    #[test]
    fn a_type_path_means_the_files_whose_namespace_makes_it() {
        let files = [
            ("cup.php", r#""declaredNamespace":"Cup","classes":[{"name":"Club","line":1}]"#),
            (
                "league.php",
                r#""declaredNamespace":"League","classes":[{"name":"Club","line":1}],"imports":[{"source":"Cup","specifiers":["Cup"],"isType":true}]"#,
            ),
            ("both.php", r#""classes":[{"name":"Club","namespace":"Cup","line":1,"endLine":9},{"name":"Club","namespace":"Away","line":11,"endLine":19}]"#),
        ];
        with_run(Given { files: &files, language: "php", ..Given::default() }, |cx| {
            let all: Vec<FileId> = cx.run.files().iter().map(|file| file.file_path).collect();
            let of = |from: &str, path: &str, line| paths(cx, &cx.files_by_type_path(cx.file_of(from), "\\", path, &all, line).unwrap());
            assert_eq!(of("cup.php", "\\League\\Club", 0), ["league.php"]);
            assert_eq!(of("cup.php", "CLUB", 0), ["cup.php", "both.php"], "it says nothing of upper case");
            assert_eq!(of("league.php", "Cup\\Club", 0), ["cup.php", "both.php"]);
            assert_eq!([of("both.php", "Club", 12), of("both.php", "Club", 2)], [vec!["both.php"], vec!["cup.php", "both.php"]]);
            assert_eq!(of("cup.php", "\\None\\Club", 0), [""; 0]);
        });
    }

    #[test]
    fn a_directory_has_its_own_files() {
        with_run(Given { files: &[("a.go", ""), ("cup/a.go", ""), ("cup/b.go", ""), ("cup/deep/c.go", "")], ..Given::default() }, |cx| {
            let directories = cx.files_by_directory().unwrap();
            let rows: Vec<_> = directories.rows().iter().map(|(directory, files)| (cx.run.texts.get(*directory), paths(cx, files))).collect();
            assert_eq!(rows, [("", vec!["a.go"]), ("cup/", vec!["cup/a.go", "cup/b.go"]), ("cup/deep/", vec!["cup/deep/c.go"])]);
        });
    }

    #[test]
    fn a_question_about_a_class_goes_to_the_twins_of_its_file() {
        let held = r#""functions":[{"name":"home","line":1,"endLine":9},{"name":"away","line":11,"endLine":19}],"classes":[{"name":"Kit","line":2,"endLine":3},{"name":"Kit","line":12,"endLine":13}]"#;
        with_run(Given { files: &[("0.go", CLUB), ("a.go", held)], ..Given::default() }, |cx| {
            let file = cx.file_of("a.go");
            let kits: Vec<_> = cx.run.analysis(file).classes.ids().collect();
            assert_eq!(
                [(0, 2), (1, 2), (1, 13), (1, 15)].map(|(kit, line)| cx.is_held_twin(file, kits[kit], line)),
                [Ok(true), Ok(false), Ok(true), Ok(false)]
            );
            assert_eq!(cx.nested_beside_import(file, cx.name("Kit")), Ok(false));
        });
    }

    #[test]
    fn the_path_of_a_name_stands_before_it() {
        let path = |written: &'static str, name: &'static str| path_to(Some(written), name).unwrap().join("/");
        assert_eq!(path("List[HomeTable.Entry]", "Entry"), "HomeTable/Entry");
        assert_eq!(path("cup.HomeTable.Entry", "Entry"), "cup/HomeTable/Entry");
        assert_eq!(path("cup.HomeTable.Entry", "HomeTable"), "HomeTable", "a name behind it, so the path is another one's");
        assert_eq!(path("Map[a.EntryRow, b.Entry]", "Entry"), "b/Entry");
        assert_eq!(path("Entry.Entry", "Entry"), "Entry/Entry");
        assert_eq!(path("Entry", "Entry"), "Entry");
        assert_eq!(path(".Entry", "Entry"), "Entry");
        assert_eq!(path("Kit", "Entry"), "Entry");
        assert_eq!(path("Größe.Entry", "Entry"), "e/Entry", "a word is one of ASCII");
        assert_eq!(path_to(None, "Entry").unwrap(), ["Entry"]);
    }
}
