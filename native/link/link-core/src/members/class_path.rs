//! The classes of one file by the names of the classes around them (`Right.Builder`). A class is its place in the list of
//! the file.

use crate::Cx;
use link_api::{Run, Text};
use model::{ClassInfo, FileId};

/// The side of a class that a place asks for: a value of the type, or the type's name (`TwinSide`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Side {
    Class,
    Object,
}

/// The classes of a file as its rules read them.
#[derive(Clone, Copy)]
pub(super) struct Classes<'r, 'm> {
    run: &'r Run<'m>,
    all: &'m [ClassInfo],
}

impl<'r, 'm> Classes<'r, 'm> {
    pub(super) fn of(run: &'r Run<'m>, file: FileId) -> Self {
        Classes { run, all: run.analysis(file).classes.of(run.model()) }
    }

    pub(super) fn at(self, class: u32) -> &'m ClassInfo {
        &self.all[class as usize]
    }

    fn picked(self, keep: impl Fn(&ClassInfo) -> bool) -> Vec<u32> {
        (0..self.all.len() as u32).filter(|class| keep(self.at(*class))).collect()
    }

    /// Those with the name, but for the ones the reader of the file made up.
    pub(super) fn written_as(self, name: &str) -> Vec<u32> {
        let Some(name) = self.run.texts.find(name) else { return Vec::new() };
        self.picked(|class| self.run.class_name(class) == name && class.synthetic(self.run.model()).is_none())
    }

    /// Whether the file has a class of the name, made up or not.
    pub(super) fn has(self, name: &str) -> bool {
        self.first(name).is_some()
    }

    pub(super) fn first(self, name: &str) -> Option<&'m ClassInfo> {
        let name = self.run.texts.find(name)?;
        self.all.iter().find(|class| self.run.class_name(class) == name)
    }

    /// The classes that each next name stands for inside the lines of the ones before it (`Right`, then `Builder`).
    // port: src/core/symbol-linker.ts#classesNestedAlong@6115e84a4327
    pub(super) fn nested_along<'n>(self, owners: Vec<u32>, names: impl IntoIterator<Item = &'n str>) -> Vec<u32> {
        let mut current = owners;
        for name in names {
            let Some(name) = self.run.texts.find(name) else { return Vec::new() };
            // The same lines are no lines inside, so a class is never held by itself.
            let inside = |class: &ClassInfo, outer: &ClassInfo| {
                let holds = outer.line <= class.line && class.end_line <= outer.end_line;
                holds && (outer.line < class.line || class.end_line < outer.end_line)
            };
            let outer = current;
            current = self.picked(|class| self.run.class_name(class) == name && outer.iter().any(|outer| inside(class, self.at(*outer))));
            if current.is_empty() {
                break;
            }
        }
        current
    }

    /// The classes at the path of an owner and the names behind it. The owner is a class that the file writes.
    // port: src/core/symbol-linker.ts#classesAtOwnerPath@54ce317eee1e
    pub(super) fn at_owner_path<'n>(self, owner: &str, rest: impl IntoIterator<Item = &'n str>) -> Vec<u32> {
        self.nested_along(self.written_as(owner), rest)
    }

    /// Of a class and its companion object the one that the side means. Another set stays as it is.
    // port: src/core/symbol-linker.ts#onSide@94eb23021155
    pub(super) fn on_side(self, classes: Vec<u32>, side: Side) -> Vec<u32> {
        let [first, second] = classes[..] else { return classes };
        let meant = |class: u32| self.at(class).companion_object(self.run.model()).is_some() == (side == Side::Object);
        match (meant(first), meant(second)) {
            (true, false) => vec![first],
            (false, true) => vec![second],
            _ => classes,
        }
    }

    /// Whether `written` ends in the path that the class states of itself, and what stands in front of that are the classes
    /// around it.
    // port: src/core/symbol-linker.ts#statedAt@347407a8bc32
    fn stated_at(self, class: &ClassInfo, written: &str) -> bool {
        let model = self.run.model();
        let owner = || class.owner(model).map(|owner| self.run.text(owner)).filter(|owner| !owner.is_empty());
        let by_owner = || owner().map(|owner| [owner, ".", self.run.texts.get(self.run.class_name(class))].concat());
        let own = class.nested_path(model).map(|path| self.run.text(path).to_string()).or_else(by_owner);
        let Some(own) = own.filter(|own| !own.is_empty()) else { return false };
        if own == written {
            return true;
        }
        let Some(around) = written.strip_suffix(own.as_str()).and_then(|around| around.strip_suffix('.')) else { return false };
        let mut names = around.split('.');
        let head = names.next().unwrap_or_default();
        self.at_owner_path(head, names).into_iter().map(|c| self.at(c)).any(|c| c.line <= class.line && class.end_line <= c.end_line)
    }
}

impl Cx<'_, '_> {
    /// The name, or the key where the file has the name twice, of the class that the path `written` stands for in the file:
    /// the one inside the lines of its owner, or the generated one that states the path. `None` where none or two are at it.
    // port: src/core/symbol-linker.ts#nestedClassByPath@930eea2a50d9
    pub(super) fn nested_class_by_path(self, file: FileId, written: &str) -> Option<Text> {
        let (head, rest) = written.split_once('.')?;
        let (run, model) = (self.run, self.run.model());
        let classes = Classes::of(run, file);
        let states = |class: &&ClassInfo| class.nested_path(model).is_some_and(|path| run.text(path) == written);
        if let Some(generated) = classes.all.iter().find(states) {
            let name = run.class_name(generated);
            let alone = classes.all.iter().filter(|class| run.class_name(class) == name).count() == 1;
            return alone.then_some(name);
        }
        let in_lines = classes.at_owner_path(head, rest.split('.'));
        let found = if in_lines.is_empty() { classes.picked(|class| classes.stated_at(class, written)) } else { in_lines };
        let owners = classes.on_side(found, Side::Class);
        let [class] = owners[..] else { return None };
        Some(self.twins(file).class_key_in(run, classes.at(class)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{class, list, with_run, Given};

    /// The key of the class at each of these paths of `kit.go`, which holds these classes; empty where there is none.
    fn found(classes: &[String], paths: &[&str]) -> Vec<String> {
        with_run(Given { files: &[("kit.go", &list("classes", classes))], ..Given::default() }, |cx| {
            let file = cx.file_of("kit.go");
            let key = |path: &&str| cx.nested_class_by_path(file, path).map_or(String::new(), |key| cx.run.texts.get(key).to_string());
            paths.iter().map(key).collect()
        })
    }

    #[test]
    fn a_nested_class_is_the_one_inside_the_lines_of_its_owner() {
        let classes = [class("Home", [1, 9], &[], ""), class("Entry", [2, 8], &[], ""), class("Row", [3, 4], &[], ""), class("Away", [10, 19], &[], "")];
        assert_eq!(found(&classes, &["Home.Entry", "Home.Entry.Row", "Home.Row", "Away.Entry", "Home", "Club.Entry"]), ["Entry", "Row", "Row", "", "", ""]);
    }

    #[test]
    fn a_class_on_the_very_lines_of_its_owner_is_not_inside_them() {
        assert_eq!(found(&[class("Home", [1, 1], &[], ""), class("Entry", [1, 1], &[], "")], &["Home.Entry"]), [""]);
    }

    #[test]
    fn two_of_one_name_are_told_by_their_own_keys() {
        let classes = [class("Home", [1, 9], &[], ""), class("Entry", [2, 3], &[], ""), class("Away", [10, 19], &[], ""), class("Entry", [11, 12], &[], "")];
        assert_eq!(found(&classes, &["Home.Entry", "Away.Entry"]), ["Entry@L2", "Entry@L11"]);
        let twice = [class("Home", [1, 9], &[], ""), class("Entry", [2, 3], &[], ""), class("Entry", [4, 5], &[], "")];
        assert_eq!(found(&twice, &["Home.Entry"]), [""]);
    }

    #[test]
    fn of_a_class_and_its_companion_a_type_is_the_class() {
        let companion = r#""companionObject":true"#;
        let classes = [class("Home", [1, 9], &[], ""), class("Entry", [2, 3], &[], companion), class("Entry", [4, 5], &[], "")];
        assert_eq!(found(&classes, &["Home.Entry"]), ["Entry@L4"]);
        with_run(Given { files: &[("kit.go", &list("classes", &classes))], ..Given::default() }, |cx| {
            let classes = Classes::of(cx.run, cx.file_of("kit.go"));
            assert_eq!(classes.on_side(vec![1, 2], Side::Object), [1]);
            assert_eq!(classes.on_side(vec![0, 2], Side::Object), [0, 2]);
            assert_eq!(classes.on_side(vec![1], Side::Class), [1]);
        });
    }

    #[test]
    fn a_made_up_owner_holds_nothing() {
        let classes = [class("Home", [1, 9], &[], r#""synthetic":true"#), class("Entry", [2, 3], &[], "")];
        assert_eq!(found(&classes, &["Home.Entry"]), [""]);
    }

    #[test]
    fn a_generated_class_is_found_by_the_path_it_states() {
        let classes = [
            class("HomeEntry", [1, 1], &[], r#""nestedPath":"Home.Entry""#),
            class("AwayEntry", [1, 1], &[], r#""nestedPath":"Away.Entry""#),
            class("AwayEntry", [2, 2], &[], ""),
        ];
        assert_eq!(found(&classes, &["Home.Entry", "Away.Entry"]), ["HomeEntry", ""]);
    }

    #[test]
    fn a_class_that_states_its_owner_is_found_behind_the_classes_around_it() {
        let classes = [class("League", [1, 9], &[], ""), class("Entry", [2, 3], &[], r#""owner":"Home""#), class("Entry", [12, 13], &[], r#""owner":"Away""#)];
        // (The second is outside the lines of `League`.)
        assert_eq!(found(&classes, &["Home.Entry", "League.Home.Entry", "League.Away.Entry", "xHome.Entry"]), ["Entry@L2", "Entry@L2", "", ""]);
    }
}
