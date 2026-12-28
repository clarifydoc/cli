use super::targets::{Stated, Target};
use crate::basics::limits::SELF_HEADS;
use crate::classes::Hit;
use crate::tail::Tail;
use crate::{Cx, Link, Made, Res, TypeRef};
use link_api::{NumberMap, Text};
use link_shared::only;
use model::{ClassInfoKind, Confidence, SymbolLinkRelation, SymbolLinkStrategy};

/// Makes the links from the abstract methods of the classes to all their overrides, into [`Tail::overrides`]: what reaches the
/// abstract method reaches them.
// port: src/core/symbol-linker.ts#abstractFanout@9847a40b3233
pub(in crate::tail) fn abstract_fanout(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let model = cx.run.model();
    for (class, id) in cx.declared_classes() {
        let info = id.of(model);
        if info.kind == Some(ClassInfoKind::Interface) {
            continue;
        }
        let for_test = cx.is_test_support(class.file);
        for method in info.methods.ids().filter(|method| method.of(model).r#abstract(model).is_some()) {
            let (name, line) = (Text::from(method.of(model).name), method.of(model).line);
            // Each abstract overload reaches the override of its own parameters.
            let overriding = |target: Hit| -> Res<Vec<Target>> { cx.fanout_overloads(target, Stated { method, by: Some(id), file: class.file }) };
            let from = Hit { file: class.file, symbol: cx.run.texts.member(cx.run.class_name(info), name), line };
            for below in cx.overrides_below(class, name, for_test, &mut |target| Ok(!overriding(target)?.is_empty()))? {
                for target in overriding(below)? {
                    let link = tail.links.keep(cx.fanout_link(from, name, target), None);
                    tail.overrides.push(link);
                }
            }
        }
    }
    Ok(())
}

/// The call of an abstract method of one class, with the class that it is dispatched on.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Asked {
    method: Hit,
    on: TypeRef,
    for_test: bool,
}

/// Aims a call that landed on an abstract method at the one override below the class that it is dispatched on, and adds a
/// reference to the abstract method for each. The new link stands in the place of the old one, with the call of the old one.
// port: src/core/symbol-linker.ts#abstractDispatchLinks@64836cd1cc9d
pub(in crate::tail) fn abstract_dispatch_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (mut added, mut known) = (Vec::new(), NumberMap::default());
    for at in 0..tail.links.len() {
        let Made { link, call } = tail.links.made(tail.links.order()[at]);
        let Some(target) = cx.lone_override(&link, &mut known)? else { continue };
        added.push(Made { link: Link { strategy: SymbolLinkStrategy::Injection, relation: SymbolLinkRelation::Reference, ..link.clone() }, call });
        let aimed = Link {
            target_file: target.file,
            target_symbol: cx.plain(target.symbol),
            target_line: target.line,
            confidence: Some(Confidence::Inferred),
            ..link.by(SymbolLinkStrategy::InterfaceRedirect)
        };
        let aimed = tail.links.keep(aimed, call);
        tail.links.put(at, aimed);
    }
    for made in added {
        tail.links.add_made(made);
    }
    Ok(())
}

impl Cx<'_, '_> {
    /// The one override that a link to an abstract method runs. `known` keeps the overrides by what was asked: every call of
    /// one abstract method on one class asks the same.
    fn lone_override(self, link: &Link, known: &mut NumberMap<Asked, Vec<Hit>>) -> Res<Option<Hit>> {
        if link.navigational || link.relation != SymbolLinkRelation::Calls {
            return Ok(None);
        }
        let model = self.run.model();
        let Some((owner, method)) = self.cut_at_last_dot(link.target_symbol) else { return Ok(None) };
        let owner = TypeRef { name: self.count_twin_at(link.target_file, owner, link.target_line), file: link.target_file };
        let Some(class) = self.class_info(owner).filter(|_| self.is_abstract_method(owner, method)) else { return Ok(None) };
        let Some(on) = self.dispatched_on(link, owner, class.kind == Some(ClassInfoKind::Interface))? else { return Ok(None) };
        let for_test = self.is_test_support(link.source_file);
        let asked = Asked { method: Hit { file: link.target_file, symbol: link.target_symbol, line: link.target_line }, on, for_test };
        if let Some(overrides) = known.get(&asked) {
            return Ok(only(overrides).copied());
        }
        let requirement = class.methods.of(model).iter().find(|own| own.line == link.target_line && own.name == method);
        let answers = |target| requirement.is_none_or(|own| self.may_override_by_count(target, own, link.target_file));
        let overrides = self.overrides_below(on, method, for_test, &mut |target| Ok(answers(target)))?;
        let lone = only(&overrides).copied();
        known.insert(asked, overrides);
        Ok(lone)
    }

    /// The class that the call is dispatched on: the one of the caller where it calls the method on itself and has the owner
    /// among its bases, else the declared type of the receiver, else the owner. The implementations of an interface have rules
    /// of their own for a typed receiver.
    fn dispatched_on(self, link: &Link, owner: TypeRef, is_interface: bool) -> Res<Option<TypeRef>> {
        let called = self.run.texts.get(link.call_name);
        let is_on_self = called.split_once('.').is_none_or(|(head, member)| !member.contains('.') && SELF_HEADS.contains(&head));
        if let Some((caller, _)) = self.cut_at_last_dot(link.source_symbol).filter(|_| is_on_self) {
            let caller = TypeRef { name: self.count_twin_at(link.source_file, caller, link.source_line), file: link.source_file };
            if self.class_of(caller).is_some() && self.base_chain(caller)?.contains(&owner) {
                return Ok(Some(caller));
            }
        }

        let receiver = link.via_type.filter(|name| *name != Text::EMPTY).zip(link.via_type_file).map(|(name, file)| TypeRef { name, file });
        Ok((!is_interface).then_some(receiver.unwrap_or(owner)))
    }
}
