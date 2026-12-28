//! The methods that a call of a requirement may run (`requirementQuestions`).

use super::type_identity::TypeIdentity;
use super::FlowHost;
use crate::basics::names::before_last_point;
use crate::tail::{LinkId, Links, MethodRef};
use crate::{Cx, Res, TypeRef};
use link_api::{NumberMap, NumberSet, NumberTable, Text};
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
    /// Their numbers.
    pub(super) numbers: RefCell<NumberMap<Rc<ReceiverFacts>, ReceiverId>>,
    pub(super) answers: RefCell<NumberMap<Asked, Rc<[MethodRef]>>>,
}

/// What a call says of its receiver. Two that are equal are one receiver.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(super) struct ReceiverFacts {
    /// The type that it is declared with.
    pub(super) of_type: Option<TypeRef>,
    /// What that closes the type parameters of the interface over, in their order.
    pub(super) type_args: Option<Vec<Option<TypeIdentity>>>,
}

impl Requirements {
    /// The fan-outs of a run: the interfaces and then the abstract methods, both onto what answers them.
    // port: src/core/symbol-linker.ts#requirementQuestions@79d141b1c351
    pub(super) fn of(links: &Links, fanouts: [&[LinkId]; 2]) -> Self {
        let mut made = Requirements::default();
        for link in fanouts.into_iter().flatten().map(|link| links.get(*link)) {
            let from = MethodRef { file: link.source_file, symbol: link.source_symbol, line: link.source_line };
            made.next.get_or_set(from, Vec::new).push(target_of(link));
        }
        made
    }

    /// The methods below a requirement: an abstract class that implements the interface may leave the method to its own
    /// subclasses.
    fn below(&self, requirement: MethodRef) -> Vec<MethodRef> {
        let right_below = |method: MethodRef| self.next.get(method).into_iter().flatten().copied();
        let mut found: NumberTable<MethodRef, ()> = NumberTable::default();
        let mut queue: Vec<MethodRef> = right_below(requirement).collect();
        let mut at = 0;
        while let Some(&method) = queue.get(at) {
            at += 1;
            if method != requirement && !found.contains(method) {
                found.set(method, ());
                queue.extend(right_below(method));
            }
        }
        found.rows().iter().map(|(method, ())| *method).collect()
    }

    fn number_of(&self, facts: ReceiverFacts) -> ReceiverId {
        if let Some(known) = self.numbers.borrow().get(&facts) {
            return *known;
        }
        let mut receivers = self.receivers.borrow_mut();
        let (number, facts) = (ReceiverId(receivers.len() as u32), Rc::new(facts));
        receivers.push(facts.clone());
        self.numbers.borrow_mut().insert(facts, number);
        number
    }
}

fn target_of(link: &crate::Link) -> MethodRef {
    MethodRef { file: link.target_file, symbol: link.target_symbol, line: link.target_line }
}

/// The class that the symbol of a member names (`Club` of `Club.save`).
// port: src/core/symbol-linker.ts#ownerOfMember@19d942afd4e1
pub(super) fn owner_of_member(cx: Cx, member: MethodRef) -> TypeRef {
    let texts = &cx.run.texts;
    TypeRef { name: texts.keep(before_last_point(texts.get(member.symbol))), file: member.file }
}

impl FlowHost<'_, '_, '_> {
    /// The methods that a call which rests on the requirement may run, each with its own line. With a receiver only those that a
    /// value of it can have. Empty where the function is no requirement.
    pub(in crate::tail) fn implementers_of(&self, requirement: MethodRef, receiver: Option<ReceiverId>) -> Res<Rc<[MethodRef]>> {
        let Requirements { next, receivers, answers, .. } = &self.requirements;
        if !next.contains(requirement) {
            return Ok(Rc::new([]));
        }
        if let Some(known) = answers.borrow().get(&(requirement, receiver)) {
            return Ok(known.clone());
        }
        let facts = receiver.map(|receiver| receivers.borrow()[receiver.0 as usize].clone());
        let mut found = match receiver {
            Some(_) => self.implementers_of(requirement, None)?.to_vec(),
            None => self.requirements.below(requirement),
        };
        if let Some(of_type) = facts.as_ref().and_then(|facts| facts.of_type) {
            let classes = self.cx.classes_of_value(of_type)?;
            found.retain(|body| classes.contains(&owner_of_member(self.cx, *body)));
        }
        if let Some(wanted) = facts.as_ref().and_then(|facts| facts.type_args.as_deref()) {
            let mut kept = Vec::new();
            for body in found {
                if self.cx.may_close_over(body, requirement, wanted)? {
                    kept.push(body);
                }
            }
            found = kept;
        }
        let found: Rc<[MethodRef]> = found.into();
        answers.borrow_mut().insert((requirement, receiver), found.clone());
        Ok(found)
    }

    /// What the call of a link says of the value that it runs a requirement on. `None` where it says nothing.
    pub(in crate::tail) fn receiver_of(&self, link: LinkId) -> Res<Option<ReceiverId>> {
        let link = self.links.get(link);
        let requirement = target_of(link);
        if !self.requirements.next.contains(requirement) {
            return Ok(None);
        }
        let of_type = link.via_type.and_then(Text::said).zip(link.via_type_file).map(|(name, file)| TypeRef { name, file });
        let type_args = self.cx.receiver_type_arguments(link, owner_of_member(self.cx, requirement))?;
        let says = of_type.is_some() || type_args.is_some();
        Ok(says.then(|| self.requirements.number_of(ReceiverFacts { of_type, type_args })))
    }
}

impl Cx<'_, '_> {
    /// The classes whose methods a value of the declared type can run: those that implement the interface or one that extends
    /// it, or the class itself, with the classes below them and those that each extends.
    // port: src/core/symbol-linker.ts#classesOfValue@75de89d97a80
    fn classes_of_value(self, of_type: TypeRef) -> Res<Rc<NumberSet<TypeRef>>> {
        self.caches.tail.values.classes_of_values.get_or_try(of_type, || {
            let below = self.subclasses()?;
            let interfaces = &self.tables.interfaces;
            let implementing = |interface| interfaces.at(interface).impls.iter().map(|one| TypeRef { name: one.twin_key.unwrap_or(one.class), file: one.file });
            let mut queue: Vec<TypeRef> = match self.interface_id_at(of_type.file, of_type.name) {
                Some(interface) => self.interface_family(interface).into_iter().flat_map(implementing).collect(),
                None => vec![of_type],
            };
            let (mut seen, mut classes) = (NumberSet::default(), NumberSet::default());
            let mut at = 0;
            while let Some(&class) = queue.get(at) {
                at += 1;
                if !seen.insert(class) {
                    continue;
                }
                for base in self.base_chain(class)? {
                    classes.insert(TypeRef { name: self.plain(base.name), file: base.file });
                }
                queue.extend(below.get(&class).into_iter().flatten());
            }
            Ok(Rc::new(classes))
        })
    }
}
