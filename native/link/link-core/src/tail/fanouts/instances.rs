use crate::tail::{MethodRef, Tail};
use crate::Res;
use link_api::{NumberTable, Text};
use model::{FileId, FunctionInfo, Id};

/// The anonymous instances of a project (`new Ledger { def total() … }`), as the links onto their members need them.
#[derive(Clone, Default)]
pub struct Instances {
    /// The one body that a method of an interface has: a member of the only instance, where no class implements the interface.
    pub lone_body: NumberTable<MethodRef, LoneBody>,
    /// Every member of an instance.
    pub members: NumberTable<MethodRef, ()>,
}

/// The body of a requirement that has one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LoneBody {
    pub file: FileId,
    pub symbol: Text,
    pub member: Id<FunctionInfo>,
    /// A test builds or implements the interface too: what the call of a test runs is open.
    pub test_has_own: bool,
}

/// Fills [`Tail::instances`], and adds the links from the methods of the interfaces to the members that answer them to
/// [`Tail::fanout`], behind those of the classes.
pub(in crate::tail) fn anonymous_instances(tail: &mut Tail) -> Res<()> {
    unwritten!("anonymousInstances", 26224; tail)
}
