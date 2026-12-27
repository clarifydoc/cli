//! The classes of a file by where they stand in one another, for the languages whose nested classes are attributes of their
//! owners.

use crate::groups::Groups;
use crate::tables::{classes_around, classes_in_order, nested_are_members};
use crate::{name_set::NameSet, Cx, SymbolDef};
use link_api::Text;
use model::{ClassInfo, FileId};

/// How the classes of a file nest, by the place of a class in its list. The classes inside each class are not kept, since no
/// question of so far asks for them.
pub(crate) struct ClassNesting {
    /// The innermost class around each.
    pub around: Vec<Option<u32>>,
    /// Those of a name in the order of the lines.
    pub named: Groups<u32>,
}

impl<'r, 'm> Cx<'r, 'm> {
    // port: src/core/symbol-linker.ts#classNesting@2807485a7439
    pub(crate) fn class_nesting(self, file: FileId) -> &'r ClassNesting {
        self.caches.classes.nestings.of(self.run, file, || {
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
        nested_are_members(self.run, self.run.language_of(file))
    }

    /// Whether the file declares classes of the name and each one inside another class, so that no bare name outside their
    /// owners means one.
    // port: src/core/symbol-linker.ts#onlyNestedIn@e6e554186172
    pub(crate) fn only_nested_in(self, file: FileId, name: Text) -> bool {
        if !self.nested_are_members(file) || !self.nested_class_names().contains(name) {
            return false;
        }
        let ClassNesting { around, named } = self.class_nesting(file);
        let mut named = named.of(name);
        named.len() > 0 && named.all(|class| around[class as usize].is_some())
    }

    /// The class of the name whose lines hold the line, the innermost of several (`classAround`).
    // port: src/core/symbol-linker.ts#classAround@60d3d226200f
    pub(crate) fn class_open_at(self, file: FileId, name: Text, line: u32) -> Option<&'m ClassInfo> {
        let classes = self.run.analysis(file).classes.of(self.run.model());
        let mut named = self.class_nesting(file).named.of(name).map(|class| &classes[class as usize]);
        named.rfind(|class| class.line <= line && line <= class.end_line)
    }

    /// Whether the definition is a class that another one of the file nests, in a language where it is an attribute of its
    /// owner: then it is a member of no other class (`self.Kit()` where neither the class nor its bases nest a `Kit`). With
    /// `or_top_level`, for a name that is read as a member, a class that stands by itself is no member either.
    // port: src/core/symbol-linker.ts#nestedElsewhere@54cea1bd042c
    pub(crate) fn nested_elsewhere(self, file: FileId, def: SymbolDef, or_top_level: bool) -> bool {
        if !self.nested_are_members(file) || !self.nested_class_names().contains(def.name) {
            return false;
        }
        let classes = self.run.analysis(file).classes.of(self.run.model());
        let ClassNesting { around, named } = self.class_nesting(file);
        named.of(def.name).find(|class| classes[*class as usize].line == def.line).is_some_and(|class| or_top_level || around[class as usize].is_some())
    }
}
