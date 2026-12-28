//! The methods that a call of a requirement may run (`requirementQuestions`).

use super::FlowHost;
use crate::tail::{LinkId, MethodRef};
use crate::{Res, TypeRef};
use link_api::{NumberMap, NumberTable, Text};
use std::cell::RefCell;
use std::rc::Rc;

/// What a call says of the value that it runs a requirement on: the same number for the same answer. Who has one only hands it
/// back.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(in crate::tail) struct ReceiverId(u32);

/// A requirement and who it is called on.
type Asked = (MethodRef, Option<ReceiverId>);

/// The fan-outs by where they begin, and what was asked of them.
#[derive(Default)]
pub(super) struct Requirements {
    /// What the links of a requirement name, in the order of the links.
    pub(super) next: NumberTable<MethodRef, Vec<MethodRef>>,
    /// The receivers by their numbers.
    pub(super) receivers: RefCell<Vec<Rc<ReceiverFacts>>>,
    pub(super) answers: RefCell<NumberMap<Asked, Rc<[MethodRef]>>>,
}

/// What a call says of its receiver. Two that are equal are one receiver.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct ReceiverFacts {
    /// The type that it is declared with.
    pub(super) of_type: Option<TypeRef>,
    /// What that closes the type parameters of the interface over, in their order.
    pub(super) type_args: Option<Vec<Option<TypeIdentity>>>,
}

/// A type argument that says which type it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(super) enum TypeIdentity {
    Class(TypeRef),
    /// The key that every spelling of a value has.
    Value(Text),
}

impl FlowHost<'_, '_, '_> {
    /// The methods that a call which rests on the requirement may run, each with its own line. With a receiver only those that a
    /// value of it can have. Empty where the function is no requirement.
    pub(in crate::tail) fn implementers_of(&self, requirement: MethodRef, receiver: Option<ReceiverId>) -> Res<Rc<[MethodRef]>> {
        unwritten!("requirementQuestions.implementersOf", 11770; self.requirements, requirement, receiver)
    }

    /// What the call of a link says of the value that it runs a requirement on. `None` where it says nothing.
    pub(in crate::tail) fn receiver_of(&self, link: LinkId) -> Res<Option<ReceiverId>> {
        unwritten!("requirementQuestions.receiverOf", 11788; self.requirements, link)
    }
}
