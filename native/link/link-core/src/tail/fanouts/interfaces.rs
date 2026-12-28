use super::requirement::is_own_static;
use super::targets::{Stated, Target};
use crate::classes::ancestors::{MemberWalk, Seen};
use crate::classes::{Hit, MemberSide};
use crate::tables::{Implementation, InterfaceId, InterfaceMethod};
use crate::tail::Tail;
use crate::{Cx, Res, TypeRef};
use link_api::{NumberSet, Text};
use link_shared::only;
use model::FileId;
use std::cell::Cell;

/// Makes the links from the methods of the interfaces to the methods of the classes that implement them, into [`Tail::fanout`].
/// It is the part of the TypeScript that `linkFiles` holds itself. A call lands on the one implementation where it is linked,
/// but a route that is declared on the interface stands on the method of the interface, and reaches what it does only through
/// such a link.
pub(in crate::tail) fn interface_fanout(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    for (_, id) in cx.tables.interfaces.rows() {
        // A class that implements an interface which extends this one implements the methods of this one too.
        let family = cx.interface_family(*id);
        let implementations = cx.implementations_of(&family);
        let interface = cx.tables.interfaces.at(*id);
        for method in interface.methods.iter().filter(|_| !implementations.is_empty()) {
            // A method that is inherited is linked for the interface that declares it.
            if method.inherited || is_own_static(cx.run, method.function.of(cx.run.model())) {
                continue;
            }
            let from = Hit { file: interface.file, symbol: cx.run.texts.member(interface.name, method.name), line: method.line };
            for implementation in &implementations {
                for target in cx.fanned_out(*id, method, implementation, &family)? {
                    let link = tail.links.keep(cx.fanout_link(from, method.name, target), None);
                    tail.fanout.push(link);
                }
            }
        }
    }
    Ok(())
}

impl Cx<'_, '_> {
    /// The bodies that answer a method of the interface for one class that implements it.
    fn fanned_out(self, interface: InterfaceId, method: &InterfaceMethod, implementation: &Implementation, family: &[InterfaceId]) -> Res<Vec<Target>> {
        let interfaces = &self.tables.interfaces;
        let interface = interfaces.at(interface);
        let stated = Stated { method: method.function, by: interface.declaration, file: interface.file };
        let answering = |target: Hit| self.fanout_overloads(target, stated);
        let for_test = self.is_test_support(interface.file);
        let class = TypeRef { name: implementation.twin_key.unwrap_or(implementation.class), file: implementation.file };
        let declared = self.declared_for(class, interface.name, method.name, stated)?;
        if declared.is_empty() {
            // A base that names the interface and has none of its methods: each class below it that inherits the interface runs
            // its own.
            let answers = &mut |target| Ok(!answering(target)?.is_empty());
            let below = self.overrides_below(class, method.name, for_test, answers)?;
            return below.into_iter().map(answering).collect::<Res<Vec<_>>>().map(|found| found.concat());
        }
        let mut targets = declared;
        for namesake in self.namesake_overrides(TypeRef { name: implementation.class, file: class.file }, implementation.twin_key, method.name)? {
            targets.extend(answering(namesake)?);
        }
        // A class that has none takes the one of the interface or of one that extends it: there is nothing to fan out to. A
        // double of a test is nothing that other code reaches.
        let is_of_interface =
            |at: Hit| family.iter().map(|id| interfaces.at(*id)).any(|one| at.file == one.file && self.member_name(one.name, method.name) == Some(at.symbol));
        targets.retain(|target| !is_of_interface(target.at) && (for_test || !self.is_test_support(target.at.file)));
        Ok(targets)
    }

    /// The methods of the class, or of a base of it, that answer the method of the interface: those that the class writes for
    /// this interface by its name, one for each of its type arguments, else what a call would run.
    fn declared_for(self, class: TypeRef, interface: Text, method: Text, stated: Stated) -> Res<Vec<Target>> {
        let model = self.run.model();
        let answering = |target: Hit| self.fanout_overloads(target, stated);
        let mut explicit = self.explicit_implementations(class, self.run.texts.get(interface), method);
        let has_siblings = || {
            let mut methods = stated.by.map(|by| by.of(model).methods).unwrap_or_default().ids();
            methods.any(|own| own != stated.method && own.of(model).name == method)
        };
        // One that is written for the interface answers its own overload. The class can have another one plainly.
        if let Some(first) = explicit.first().filter(|_| has_siblings()) {
            let own = answering(*first)?;
            explicit.retain(|target| own.iter().any(|own| own.at.line == target.line));
        }
        if !explicit.is_empty() {
            return Ok(explicit.into_iter().map(|at| Target { at, chosen: true }).collect());
        }
        let Some(found) = self.instance_member(class, method, None)? else { return Ok(Vec::new()) };
        let own = answering(found)?;
        if !own.is_empty() {
            return Ok(own);
        }
        // The overloads of the class itself have other parameters. Those of a base may have these.
        let stopped = Cell::new(None);
        let unusable = |file: FileId, symbol: Text| match answering(Hit { file, symbol, line: 0 }) {
            Ok(found) => found.is_empty(),
            Err(stop) => {
                stopped.set(Some(stop));
                false
            }
        };
        let walk = MemberWalk { unusable: Some(&unusable), ..MemberWalk::of(method, None, MemberSide::Instance, false) };
        let above = self.method_along_ancestors(class, walk, &mut Seen::default())?;
        match (stopped.take(), above) {
            (Some(stop), _) => Err(stop),
            (None, Some(above)) => answering(above),
            (None, None) => Ok(Vec::new()),
        }
    }

    /// The classes that implement one of the interfaces, each once.
    // port: src/core/symbol-linker.ts#uniqueImpls@409137dd86ef
    fn implementations_of(self, family: &[InterfaceId]) -> Vec<Implementation> {
        let of = |id: &InterfaceId| &self.tables.interfaces.at(*id).impls;
        if let Some(own) = only(family) {
            return of(own).clone();
        }
        let mut seen = NumberSet::default();
        family.iter().flat_map(of).copied().filter(|one| seen.insert((one.file, one.twin_key.unwrap_or(one.class)))).collect()
    }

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
