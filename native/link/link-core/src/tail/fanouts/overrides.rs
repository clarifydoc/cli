use crate::basics::limits::MAX_BASE_DEPTH;
use crate::classes::Hit;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberSet, Text};

impl Cx<'_, '_> {
    /// Every override of the method below the class: on each path down from it the nearest class that has the method with a
    /// body. A class that only declares it again is passed, and so is one whose method `answers` refuses, as that is another
    /// overload. The classes of a test count for a test alone, and so does what is below them.
    // port: src/core/symbol-linker.ts#overridesBelow@6f2327459120
    pub(super) fn overrides_below(self, class: TypeRef, method: Text, for_test: bool, answers: &mut dyn FnMut(Hit) -> Res<bool>) -> Res<Vec<Hit>> {
        let (mut level, mut found) = (vec![class], Vec::new());
        let mut seen = NumberSet::default();
        seen.insert(class);
        for _ in 0..MAX_BASE_DEPTH {
            let mut next = Vec::new();
            for above in level {
                for below in self.right_below(above)? {
                    if !seen.insert(*below) || !for_test && self.is_test_support(below.file) {
                        continue;
                    }
                    let own = if self.is_abstract_method(*below, method) { None } else { self.member_hit(*below, method) };
                    match own {
                        Some(target) if answers(target)? => found.push(target),
                        _ => next.push(*below),
                    }
                }
            }
            level = next;
        }
        Ok(found)
    }
}
