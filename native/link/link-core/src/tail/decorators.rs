//! The decorators, annotations and attributes of the project's own.

use super::Tail;
use crate::Res;

/// Adds the links from what is decorated to the definitions that its decorators name. It reads the links that stand in the list.
pub(super) fn decorator_links(tail: &mut Tail) -> Res<()> {
    unwritten!("buildDecoratorLinks", 944; tail)
}
