//! The classes of a file by where they stand in one another, for the languages whose nested classes are attributes of their
//! owners.

use crate::groups::Groups;
use crate::tables::{classes_around, classes_in_order};
use crate::{name_set::NameSet, Cx, Res};
use link_api::Text;
use model::FileId;

/// How the classes of a file nest, by the place of a class in its list. The classes inside each class are not kept, since no
/// question of so far asks for them.
pub(crate) struct ClassNesting {
    /// The innermost class around each.
    pub around: Vec<Option<u32>>,
    /// Those of a name in the order of the lines.
    pub named: Groups<u32>,
}

impl<'r> Cx<'r, '_> {
    // port: src/core/symbol-linker.ts#classNesting@2807485a7439
    pub(crate) fn class_nesting(self, file: FileId) -> &'r ClassNesting {
        self.caches.classes.nestings.of(file, || {
            let model = self.run.model();
            let classes = self.run.analysis(file).classes.of(model);
            let ordered = classes_in_order(model, classes);
            let around = classes_around(classes, &ordered);
            ClassNesting { around, named: Groups::new(ordered.iter().map(|class| (self.run.class_name(&classes[*class as usize]), *class)).collect()) }
        })
    }

    /// The names of the classes that some class of their file nests.
    // port: src/core/symbol-linker.ts#nestedClassNames@a445ed724126
    pub(crate) fn nested_class_names(self) -> &'r NameSet {
        self.caches.classes.nested_class_names.get_or_init(|| {
            let mut names: Vec<Text> = Vec::new();
            for file in self.run.files() {
                let classes = file.classes.of(self.run.model());
                if classes.len() < 2 || !self.nested_are_members(file.file_path) {
                    continue;
                }
                let around = &self.class_nesting(file.file_path).around;
                names.extend(classes.iter().zip(around).filter(|(_, around)| around.is_some()).map(|(class, _)| self.run.class_name(class)));
            }
            names.into_iter().collect()
        })
    }

    /// Whether a nested class is an attribute of its owner, by the language of the file.
    pub(crate) fn nested_are_members(self, file: FileId) -> bool {
        self.run.facts_for(self.run.language_of(file)).is_some_and(|stated| stated.nested_classes_are_members.is_some())
    }

    /// Whether the file declares classes of the name and each one inside another class, so that no bare name outside their
    /// owners means one.
    // port: src/core/symbol-linker.ts#onlyNestedIn@e6e554186172
    pub(crate) fn only_nested_in(self, file: FileId, name: Text) -> Res<bool> {
        if !self.nested_are_members(file) || !self.nested_class_names().contains(name) {
            return Ok(false);
        }
        let ClassNesting { around, named } = self.class_nesting(file);
        let mut named = named.of(name);
        Ok(named.len() > 0 && named.all(|class| around[class as usize].is_some()))
    }
}
