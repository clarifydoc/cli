use crate::tail::Tail;
use crate::Res;

/// Folds the links that differ only in how a name is spelled, those of [`Tail::pending`] behind the ones of the list.
pub(in crate::tail) fn merged(tail: &mut Tail) -> Res<()> {
    unwritten!("dedupSymbolLinks", 205; tail)
}
