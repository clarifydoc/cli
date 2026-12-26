//! The locals of a function that name the block they are declared in (`src/core/block-locals.ts`).

use crate::name_set::NameSet;
use model::{FunctionInfo, FunctionInfoLocalTypes, Id, Model, Num};

/// Whether a local of the function states the block it is declared in.
// port: src/core/block-locals.ts#statesBlocks@e0a843118579
pub(super) fn states_blocks(model: &Model, function: &FunctionInfo) -> bool {
    function.local_types.is_some_and(|locals| locals.of(model).iter().any(|local| local.line.is_some() || local.end_line(model).is_some()))
}

/// The locals that a call on the line sees, in their order: those whose block holds the line and those that state none,
/// but for one that a block in sight declares again. Without a line it is all of them.
// port: src/core/block-locals.ts#visibleLocals@dabaac50958f
// port: src/core/block-locals.ts#readAtLine@ae56a92cb2cd
pub(super) fn visible_locals(model: &Model, function: Id<FunctionInfo>, line: Option<u32>) -> impl Iterator<Item = &FunctionInfoLocalTypes> {
    let locals = function.of(model).local_types.map_or(&[][..], |locals| locals.of(model));
    let from = |local: &FunctionInfoLocalTypes| local.line.map(Num::get);
    let to = |local: &FunctionInfoLocalTypes| local.end_line(model).map(Num::get);
    let holds = move |local: &FunctionInfoLocalTypes, line: u32| from(local).is_none_or(|from| from <= line) && to(local).is_none_or(|to| line <= to);
    let inner: NameSet =
        locals.iter().filter(|local| line.is_some_and(|line| holds(local, line)) && to(local).is_some()).map(|local| local.name.into()).collect();
    locals
        .iter()
        .filter(move |local| line.is_none_or(|line| holds(local, line)) && (from(local).is_some() || to(local).is_some() || !inner.contains(local.name.into())))
}
