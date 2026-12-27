//! The classes by their name as `buildMemberTypes` looks them up. The tables of the run are made after it, and hold other
//! rows: see [`ClassIndex`].

use super::lookup::type_files;
use crate::languages::types_span_files;
use crate::tables::{ClassAt, ClassFiles};
use crate::{ClassIndex, Cx};
use link_api::{NumberMap, Text};
use link_shared::dir_with_slash;
use model::{ClassInfo, FileId, Id};

/// How many files of a name are kept (`CLASS_CANDIDATE_CAP`). Of a type that spans files each folder has one all the same,
/// up to the other number: so the folder of who asks is not crowded out by a namesake whose methods fill many files.
const MOST_FILES: usize = 8;
const MOST_FOLDERS: usize = MOST_FILES * 8;

/// `classToFiles`, `declAt` and `extendedBelow`.
#[derive(Default)]
pub(super) struct OwnIndex {
    files: ClassFiles,
    /// The last class of a name in a file.
    at: ClassAt,
    /// The declaration of a type that its own file extends below it (a Swift `extension` under its class), where `at` holds
    /// the last such part: that one states no base and none of the properties of the declaration.
    extended_below: NumberMap<(FileId, Text), Id<ClassInfo>>,
}

impl OwnIndex {
    pub(super) fn of(cx: Cx) -> Self {
        let (run, model) = (cx.run, cx.run.model());
        let mut index = OwnIndex::default();
        // The file that is kept for a name and a folder.
        let mut kept: NumberMap<(Text, Text), FileId> = NumberMap::default();
        for analysis in type_files(run) {
            let file = analysis.file_path;
            let folder = types_span_files(run, analysis.language).then(|| run.texts.keep(dir_with_slash(run.path(file))));
            for place in cx.twins(file).classes_by_name(run) {
                let id = analysis.classes.id(*place).expect("a class of the file");
                let class = id.of(model);
                let name = run.class_name(class);
                if let Some(folder) = folder {
                    index.keep_for_folder(cx, file, class, name, kept.entry((name, folder)).or_insert(file));
                }
                index.keep(file, name);
                index.declare(cx, (file, name), id);
            }
        }
        index
    }

    /// `kept` is the file that the folder has for the name so far, this one where it had none.
    fn keep_for_folder(&mut self, cx: Cx, file: FileId, class: &ClassInfo, name: Text, kept: &mut FileId) {
        let model = cx.run.model();
        let Some(files) = self.files.0.get_mut(name).filter(|files| (MOST_FILES..MOST_FOLDERS).contains(&files.len())) else { return };
        if *kept == file {
            if !files.contains(&file) {
                files.push(file);
            }
            return;
        }
        // A file that only attaches methods to the type gives its place to one that declares it.
        let stand_in = |file| self.at.own.get((file, name)).is_some_and(|class| class.of(model).member_span_only(model).is_some());
        if class.member_span_only(model).is_none() && stand_in(*kept) {
            if let Some(place) = files.iter_mut().find(|held| **held == *kept) {
                *place = file;
            }
            *kept = file;
        }
    }

    fn keep(&mut self, file: FileId, name: Text) {
        match self.files.0.get_mut(name) {
            None => self.files.0.set(name, vec![file]),
            Some(files) if files.len() < MOST_FILES && !files.contains(&file) => files.push(file),
            Some(_) => {}
        }
    }

    fn declare(&mut self, cx: Cx, at: (FileId, Text), class: Id<ClassInfo>) {
        let extends = |class: Id<ClassInfo>| class.of(cx.run.model()).extension.is_some();
        let prior = self.at.own.get(at).copied();
        if !extends(class) {
            self.extended_below.remove(&at);
        } else if let Some(prior) = prior.filter(|prior| !extends(*prior)) {
            self.extended_below.insert(at, prior);
        }
        self.at.own.set(at, class);
    }

    pub(super) fn classes(&self) -> ClassIndex<'_> {
        ClassIndex { files: &self.files, at: &self.at }
    }

    pub(super) fn extended_below(&self, file: FileId, name: Text) -> Option<Id<ClassInfo>> {
        self.extended_below.get(&(file, name)).copied()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, list, with_run, Given};

    fn paths<'m>(cx: Cx<'_, 'm>, index: &OwnIndex, name: &str) -> Vec<&'m str> {
        index.classes().files.of(cx.name(name)).iter().map(|file| cx.run.path(*file)).collect()
    }

    #[test]
    fn of_a_name_the_first_files_are_kept_and_the_last_class_of_each() {
        let two = list("classes", &[class("Kit", [1, 2], &[], ""), class("Kit", [3, 4], &[], ""), class("Boot", [5, 6], &[], "")]);
        let files: Vec<String> = (0..10).map(|at| format!("club{at}.go")).collect();
        let files: Vec<(&str, &str)> = files.iter().map(|path| (&**path, &*two)).collect();
        with_run(Given { files: &files, ..Given::default() }, |cx| {
            let index = OwnIndex::of(cx);
            assert_eq!(paths(cx, &index, "Kit"), files[..8].iter().map(|(path, _)| *path).collect::<Vec<_>>());
            let last = index.classes().at.own.get((cx.file_of("club9.go"), cx.name("Kit"))).unwrap();
            assert_eq!((last.of(cx.run.model()).line, paths(cx, &index, "Car")), (3, vec![]));
        });
    }

    #[test]
    fn of_a_type_in_parts_each_folder_has_a_file_and_the_declaration_goes_before_a_stand_in() {
        let (part, whole) = (r#""memberSpanOnly":true"#, "");
        let one = |more| list("classes", &[class("Kit", [1, 2], &[], more)]);
        let [part, whole] = [part, whole].map(one);
        let first: Vec<String> = (0..8).map(|at| format!("club/{at}.go")).collect();
        let mut files: Vec<(&str, &str)> = first.iter().map(|path| (&**path, &*whole)).collect();
        files.extend([
            ("away/a.go", &*part),
            ("away/b.go", &*part),
            ("away/c.go", &*whole),
            ("away/d.go", &*whole),
            ("cup/a.go", &*whole),
            ("club/9.go", &*whole),
        ]);
        with_run(Given { stated: r#""typesSpanFiles":true"#, files: &files, ..Given::default() }, |cx| {
            let index = OwnIndex::of(cx);
            assert_eq!(paths(cx, &index, "Kit")[8..], ["away/c.go", "cup/a.go"]);
        });
    }

    #[test]
    fn a_type_that_its_file_extends_keeps_its_declaration() {
        let part = |line| class("Kit", [line, line], &[], r#""extension":true"#);
        let below = list("classes", &[class("Kit", [1, 2], &[], ""), part(4), part(6)]);
        let above = list("classes", &[part(1), class("Kit", [4, 5], &[], "")]);
        with_run(Given { files: &[("below.go", &below), ("above.go", &above)], ..Given::default() }, |cx| {
            let index = OwnIndex::of(cx);
            let lines = ["below.go", "above.go"].map(|path| {
                let at = (cx.file_of(path), cx.name("Kit"));
                let line = |class: Id<ClassInfo>| class.of(cx.run.model()).line;
                (index.classes().at.own.get(at).map(|class| line(*class)), index.extended_below(at.0, at.1).map(line))
            });
            assert_eq!(lines, [(Some(6), Some(1)), (Some(4), None)]);
        });
    }
}
