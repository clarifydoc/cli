use crate::{Cx, Res};
use link_api::{NumberMap, Text};
use model::{ClassInfo, FileId, Id};
use std::cell::RefCell;
use std::rc::Rc;

/// One way in which a class closes the type parameters of a type above it: each of them that has an argument, with the argument
/// as it is written.
pub(in crate::tail) type ClosedOver = Vec<(Text, Text)>;

/// The ways by the class and the type above it.
pub(super) type Cache = RefCell<NumberMap<(Id<ClassInfo>, Id<ClassInfo>), Rc<[ClosedOver]>>>;

impl Cx<'_, '_> {
    /// What a class closes the type parameters of a generic type above it over, once for each way in which it does. Empty where
    /// its bases state no type arguments or none of them is that type.
    pub(in crate::tail) fn type_arguments_over(self, class: Id<ClassInfo>, file: FileId, above: Id<ClassInfo>, above_file: FileId) -> Res<Rc<[ClosedOver]>> {
        let known = &self.caches.tail.fanouts.type_arguments;
        unwritten!("typeArgumentsOver", 28165; known, class, file, above, above_file)
    }
}
