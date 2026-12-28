use crate::tables::InterfaceId;
use crate::tail::Tail;
use crate::{Cx, Res};

/// Makes the links from the methods of the interfaces to the methods of the classes that implement them, into [`Tail::fanout`].
/// It is the part of the TypeScript that `linkFiles` holds itself.
pub(in crate::tail) fn interface_fanout(tail: &mut Tail) -> Res<()> {
    unwritten!("interfaceFanout", 859; tail)
}

impl Cx<'_, '_> {
    /// An interface and every one that extends it, at any depth, itself first.
    // port: src/core/symbol-linker.ts#interfaceFamily@40e98191af23
    pub(in crate::tail) fn interface_family(self, interface: InterfaceId) -> Vec<InterfaceId> {
        let mut family = vec![interface];
        let mut at = 0;
        while let Some(one) = family.get(at) {
            for below in &self.tables.interfaces.at(*one).extended_by {
                if !family.contains(below) {
                    family.push(*below);
                }
            }
            at += 1;
        }
        family
    }
}
