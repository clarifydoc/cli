//! What an alias of a type stands for, as far as that is a primitive (`src/core/overload-aliases.ts`).

use super::super::Picking;
use crate::Res;

impl Picking<'_, '_, '_> {
    /// Whether a file declares an alias of the name, in any scope (`aliases?.declares`). It is `false` until the first question
    /// of [`Picking::key_in`] has read the aliases, as in the TypeScript.
    pub(in crate::tail::overloads) fn is_alias(&self, name: &str) -> Res<bool> {
        unwritten!("aliases?.declares", 3412; name)
    }
}
