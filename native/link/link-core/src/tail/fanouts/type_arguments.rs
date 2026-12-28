use crate::contracts::class_type_parameters;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::services::bases_of;
use model::{ClassInfo, FileId, Id};
use std::cell::RefCell;
use std::rc::Rc;

/// One way in which a class closes the type parameters of a type above it: each of them that has an argument, with the argument
/// as it is written.
pub(in crate::tail) type ClosedOver = Vec<(Text, Text)>;

/// What stands for a type parameter that a base on the way leaves out. No source writes it.
const UNSTATED: &str = "\0";

/// The ways by the class and the type above it.
pub(super) type Cache = RefCell<NumberMap<(Id<ClassInfo>, Id<ClassInfo>), Rc<[ClosedOver]>>>;

impl Cx<'_, '_> {
    /// What a class closes the type parameters of a generic type above it over, once for each way in which it does. Empty where
    /// its bases state no type arguments or none of them is that type. A type parameter whose argument a base on the way leaves
    /// out is left out. The bases are those that every part of the class names.
    // port: src/core/symbol-linker.ts#typeArgumentsOver@4acdff3cb2ea
    pub(in crate::tail) fn type_arguments_over(self, class: Id<ClassInfo>, file: FileId, above: Id<ClassInfo>, above_file: FileId) -> Res<Rc<[ClosedOver]>> {
        let known = &self.caches.tail.fanouts.type_arguments;
        if let Some(found) = known.borrow().get(&(class, above)) {
            return Ok(found.clone());
        }
        let (run, model) = (self.run, self.run.model());
        let target = TypeRef { name: run.class_name(above.of(model)), file: above_file };
        let letters = class_type_parameters(run, above.of(model)).of(model);
        let unstated = run.texts.keep(UNSTATED);
        let (mut found, mut seen) = (Vec::new(), Vec::new());
        let mut enter = |class: TypeRef, args: &[Text]| {
            let way = (class, if args == [Text::EMPTY] { Vec::new() } else { args.to_vec() });
            if seen.contains(&way) {
                return false;
            }
            seen.push(way);
            if class == target && args.len() == letters.len() {
                let stated = letters.iter().zip(args).filter(|(_, argument)| !run.texts.get(**argument).contains(UNSTATED));
                let stated: ClosedOver = stated.map(|(letter, argument)| (Text::from(*letter), *argument)).collect();
                if !stated.is_empty() {
                    found.push(stated);
                }
            }
            class != target
        };
        for part in std::iter::once(class).chain(self.other_parts(class, file)) {
            for base in bases_of(part.of(model), run) {
                self.walk_closed_types(base, file, &mut enter, Some(unstated), 0)?;
            }
        }
        let found: Rc<[ClosedOver]> = found.into();
        known.borrow_mut().insert((class, above), found.clone());
        Ok(found)
    }
}
