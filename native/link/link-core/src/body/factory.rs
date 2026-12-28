//! A member of what a factory made, which the call states (strategy 3b).

use super::{answered, Asked, Found, Step};
use crate::classes::Hit;
use crate::{Cx, Fit, Res, Site, SymbolDef};
use link_api::Text;
use link_shared::only;
use model::{Confidence, ExportInfoKind, FileId, FunctionInfo, FunctionInfoReturnedMembers, FunctionInfoReturnedMembersKind, Id, List, SymbolLinkStrategy};
use std::ops::ControlFlow;

/// A factory of the project whose source states the members of the object that it returns.
#[derive(Clone, Copy)]
struct StatedFactory {
    file: FileId,
    def: SymbolDef,
    members: List<FunctionInfoReturnedMembers>,
}

/// What a call on the result of a stated factory names.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Member {
    /// The function inside the factory by that name: a local one, or a method of an object that the result holds.
    Function(Text),
    /// A member that is written in place: its calls are those of the factory.
    InPlace,
    /// The literal does not say what the member is.
    Open,
    /// The factory returns no such function: a plain value, or no member of the name.
    Unknown,
}

/// What the call says of the member: the name that a bare call was bound to, or the path with the name of the member that its
/// head was taken from.
#[derive(Clone, Copy)]
enum Named<'a> {
    Bare(Text),
    Path { parts: &'a [Text], head_member: Option<Text> },
}

impl<'m> Cx<'_, 'm> {
    /// `m.mutateAsync(…)`, where `m` is what an imported function gave. Where the source states what a factory returns, the call
    /// names one of these members or nothing. Else a function of the name inside the factory is meant, or one that it hands on
    /// from another factory, and at last the factory itself: a value that a library made has its members in no file, and the
    /// code of the project around it is that of the factory.
    pub(super) fn through_the_factory(self, site: Site<'m>, asked: &Asked<'m>, found: Found) -> Res<Step<Found>> {
        if !asked.cross_file {
            return Ok(ControlFlow::Continue(found));
        }
        let model = self.run.model();
        let parts = asked.parts(self);
        // What a module exports as the result of a factory is the result of that, by whatever name the caller binds it.
        let given = site.via(model);
        let exported_via = match given.and_then(Text::said) {
            None if parts.len() == 2 => self.exported_factory_of(site, asked, found, parts[0]),
            _ => None,
        };
        let Some(via) = given.or(exported_via).and_then(Text::said) else { return Ok(ControlFlow::Continue(found)) };
        let Some(factory) = self.stated_factory_of(found.file, via)? else { return self.through_unstated_factory(site, asked, found, via, parts) };
        let head_member = site.call.head_member(model).map(Text::from);
        let bare = found.exported.unwrap_or(site.name);
        let member = self.stated_factory_member(factory, if asked.is_qualified { Named::Path { parts, head_member } } else { Named::Bare(bare) });
        let link = |target: (Text, u32), strategy| self.make_link(site, (factory.file, target.0, target.1), Confidence::Inferred, strategy);
        match member {
            Member::Open => self.through_unstated_factory(site, asked, found, via, parts),
            // A member of what the module exports, written in the literal that the factory returns, is a function of its own
            // (`ClubApi.closeClub`) and never the factory, which holds the code of the other members too.
            Member::InPlace if exported_via.is_some() => {
                let name = self.run.texts.find(&[self.run.texts.get(factory.def.name), ".", self.run.texts.get(parts[1])].concat());
                let inside = |own: &&FunctionInfo| own.line >= factory.def.line && own.end_line <= self.rest_of(factory.def).end_line;
                let own = name.and_then(|name| only(self.functions_named(factory.file, name).map(|own| own.of(model)).filter(inside)));
                own.map(|own| link((own.name.into(), own.line), SymbolLinkStrategy::Direct)).transpose().map(ControlFlow::Break)
            }
            Member::InPlace => link((factory.def.name, factory.def.line), SymbolLinkStrategy::FactoryVia).map(|link| ControlFlow::Break(Some(link))),
            Member::Function(name) => Ok(match self.function_inside(factory.file, factory.def, name) {
                Some(own) => ControlFlow::Break(Some(link((own.name.into(), own.line), SymbolLinkStrategy::Direct)?)),
                None => ControlFlow::Continue(found),
            }),
            Member::Unknown if asked.is_qualified => {
                // A member that holds what another factory gave, or an object that was built (`clubs: useClubApi()`): the call is
                // one on the class of that value.
                let head = head_member.unwrap_or(parts[0]);
                let is_own = factory.members.of(model).iter().any(|member| member.key == head);
                let held = if is_own { (parts.len() == 2).then_some(head) } else { (parts.len() == 3).then(|| parts[1]) };
                let Some(held) = held.and_then(Text::said) else { return Ok(ControlFlow::Continue(found)) };
                let point = self.returned_member_point(factory.file, Some(factory.def), held, self.class_before_last_dot(site.symbol))?;
                let Some(point) = point else { return Ok(ControlFlow::Continue(found)) };
                let leaf = *parts.last().expect("a name has a part");
                let link = self.link_through_point(site, point, leaf, Some(&Fit::of_call(self.run, site.call)))?;
                Ok(answered(link, found))
            }
            Member::Unknown => Ok(ControlFlow::Continue(found)),
        }
    }

    /// The call on the result of a factory whose source does not state what it returns.
    fn through_unstated_factory(self, site: Site<'m>, asked: &Asked<'m>, found: Found, via: Text, parts: &[Text]) -> Res<Step<Found>> {
        // A member that every text or list has says that the factory gave a plain value. That factory is linked where it is called.
        let leaf = *parts.last().expect("a name has a part");
        if site.via(self.run.model()).and_then(Text::said).is_none() || self.is_builtin_member(site.file, leaf) {
            return Ok(ControlFlow::Continue(found));
        }
        let of_file = self.tables.symbols.get(found.file, via).copied();
        // Where the file only hands the factory on (`export * from "./use-club-store"`), it is the one of the other file.
        let forwarded = if of_file.is_none_or(|def| def.reexport()) { self.forwarded_definition(found.file, via)? } else { None };
        let factory = forwarded.map(|forwarded| (forwarded.file, forwarded.def)).or(of_file.map(|def| (found.file, def)));
        let Some((file, def)) = factory else { return Ok(ControlFlow::Continue(found)) };
        let link = |target: Hit, strategy| Ok(ControlFlow::Break(Some(self.make_link(site, target, Confidence::Inferred, strategy)?)));
        let member = if !asked.is_qualified { Some(found.exported.unwrap_or(site.name)) } else { (parts.len() == 2).then_some(leaf) };
        if let Some(member) = member.and_then(Text::said) {
            // The factory often returns a function inside itself.
            if let Some(inner) = self.function_inside(file, def, member) {
                return link(Hit { file, symbol: inner.name.into(), line: inner.line }, SymbolLinkStrategy::Direct);
            }
            if let Some(spread) = self.spread_member(file, def.name, member, 0)? {
                return link(spread, SymbolLinkStrategy::Direct);
            }
        }
        // A construction is no factory: the member is one that the class lacks, and the call means nothing.
        if self.tables.class_at.has(file, def.name) {
            return Ok(ControlFlow::Continue(found));
        }
        link(Hit::of(file, &def), SymbolLinkStrategy::FactoryVia)
    }

    /// The factory of the name, or the one that the file hands on by it, where its source states all that it returns.
    // port: src/core/symbol-linker.ts#statedFactoryOf@de7b0142f124
    fn stated_factory_of(self, file: FileId, via: Text) -> Res<Option<StatedFactory>> {
        let model = self.run.model();
        let (file, def) = match self.tables.symbols.get(file, via).filter(|def| !def.reexport()) {
            Some(def) => (file, *def),
            None => match self.forwarded_definition(file, via)? {
                Some(forwarded) => (forwarded.file, forwarded.def),
                None => return Ok(None),
            },
        };
        let Some(function) = self.function_at(file, def).map(|function: Id<FunctionInfo>| function.of(model)) else { return Ok(None) };
        let closed = function.returned_spreads(model).is_none_or(|spreads| spreads.is_empty());
        Ok(function.returned_members(model).filter(|_| closed).map(|members| StatedFactory { file, def, members }))
    }

    /// The factory whose result the module exports under the name that the head of the call is bound to: as its default where
    /// that is what the caller imports. None where the head is no binding of that module.
    // port: src/core/symbol-linker.ts#exportedFactoryOf@11f652a579bf
    fn exported_factory_of(self, site: Site<'m>, asked: &Asked<'m>, found: Found, head: Text) -> Option<Text> {
        let model = self.run.model();
        let factories =
            || self.run.analysis(found.file).exports.of(model).iter().filter_map(|export| Some((export, export.factory_of.map(Text::from)?.said()?)));
        factories().next()?;
        let as_default =
            found.bound_default || asked.imports_here.iter().any(|import| Some(Text::from(import.source)) == site.target && self.default_binding(import, head));
        let name = found.bound_name.unwrap_or(head);
        only(factories().filter(|(export, _)| if as_default { export.kind == ExportInfoKind::Default } else { export.name == name }))
            .map(|(_, factory)| factory)
    }

    /// The member of the factory's result that the call names.
    // port: src/core/symbol-linker.ts#statedFactoryMember@f869b8b53af4
    fn stated_factory_member(self, factory: StatedFactory, named: Named) -> Member {
        let model = self.run.model();
        let find = |key: Text| factory.members.of(model).iter().find(|member| member.key == key);
        let member = |of: &FunctionInfoReturnedMembers, method: Option<Text>| {
            let local = of.local.map_or(of.key.into(), Text::from);
            match (of.kind, method) {
                (FunctionInfoReturnedMembersKind::Open, _) => Member::Open,
                // The TypeScript gives all of this as one text, so a function called `open` or `factory` is read as that word.
                (FunctionInfoReturnedMembersKind::Function, None) => match self.run.texts.get(local) {
                    "open" => Member::Open,
                    "factory" => Member::InPlace,
                    "" => Member::Unknown,
                    _ => Member::Function(local),
                },
                (FunctionInfoReturnedMembersKind::Inline | FunctionInfoReturnedMembersKind::Outer, None) => Member::InPlace,
                (FunctionInfoReturnedMembersKind::Object, Some(method)) => {
                    let texts = &self.run.texts;
                    Member::Function(texts.member(local, method))
                }
                _ => Member::Unknown,
            }
        };
        let (parts, head_member) = match named {
            Named::Bare(name) => return find(name).map_or(Member::Unknown, |of| member(of, None)),
            Named::Path { parts, head_member } => (parts, head_member),
        };
        // `actions.refresh()` of `const { actions } = useClubs()`, which the caller may have renamed.
        if let Some(own) = find(head_member.unwrap_or(parts[0])) {
            return if parts.len() == 2 { member(own, Some(parts[1])) } else { Member::Unknown };
        }
        // `club.actions.refresh()` and `club.load()` on the whole result.
        match (parts, parts.get(1).and_then(|key| find(*key))) {
            ([_, _], Some(of)) => member(of, None),
            ([_, _, method], Some(of)) => member(of, Some(*method)),
            _ => Member::Unknown,
        }
    }

    /// The one function of the name inside the factory.
    fn function_inside(self, file: FileId, factory: SymbolDef, name: Text) -> Option<&'m FunctionInfo> {
        let model = self.run.model();
        let inside = |own: &&FunctionInfo| own.line > factory.line && own.end_line <= self.rest_of(factory).end_line;
        only(self.functions_named(file, name).map(|own| own.of(model)).filter(inside))
    }

    /// Whether a value that the language itself has bears a member of the name (`startsWith`).
    fn is_builtin_member(self, file: FileId, name: Text) -> bool {
        let (run, model) = (self.run, self.run.model());
        let own = run.facts_for(run.language_of(file)).and_then(|facts| facts.builtin_members);
        let stated = own.and_then(|own| own.of(model).iter().find(|member| **member == name));
        stated.is_some_and(|member| run.shared_facts().builtin_members.has(model, *member))
    }

    /// `League.Club` of the caller `League.Club.open`; the empty text for a function, and for a route.
    fn class_before_last_dot(self, symbol: Text) -> Text {
        let name = self.run.texts.get(symbol);
        match name.rsplit_once('.') {
            Some((class, _)) if !name.starts_with("route:") => self.run.texts.keep(class),
            _ => Text::EMPTY,
        }
    }
}
