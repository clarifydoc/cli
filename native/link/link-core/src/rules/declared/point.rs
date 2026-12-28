//! The method that a call reaches through the type of a point: the implementation that a container gives for it, the one
//! implementation there is, or the member of the type itself.

use crate::calls::Made;
use crate::classes::declaration::is_type_part;
use crate::classes::{plain_symbol, Hit, MemberSide};
use crate::tables::bare_class_name;
use crate::{Cx, Fit, Link, Point, Res, Site, TypeRef};
use link_api::Text;
use link_shared::only;
use model::{Confidence, FileId, SymbolLinkRelation, SymbolLinkStrategy};

impl<'r, 'm> Cx<'r, 'm> {
    /// The link of a call of `method` on a value of the point's type: to the implementation that a container binds to it, else
    /// to the one implementation of an interface, else to the member that the type has itself, from a base, from an extension
    /// or from an interface it implements. An interface with several implementations keeps its own method.
    // port: src/core/symbol-linker.ts#linkThroughPoint@1cca1c862a7c
    pub(crate) fn link_through_point(self, site: Site<'m>, point: Point, method: Text, fit: Option<&Fit>) -> Res<Option<Link>> {
        let Some(class) = point.class() else { return self.link_through_outside_type(site, point, method, fit) };
        let link = |hit: Hit, strategy| self.make_link(site, hit, Confidence::Inferred, strategy);
        let on_type = |hit| link(hit, SymbolLinkStrategy::Injection);
        // Where the member is not the type's own, the link says on which type it was called.
        let through_type = |hit| on_type(hit).map(|link| link.through(class));
        let own_or_through = |hit: Hit| if self.is_member_of(hit.symbol, class.name) { on_type(hit) } else { through_type(hit) };

        // A query of a class answers its class-level methods first.
        if point.class_side {
            if let Some(hit) = self.member_of(class, method, Some(site.file), MemberSide::Class, true)? {
                return own_or_through(hit).map(Some);
            }
        }
        if let Some(bound) = self.bound_implementation(site.file, &point)? {
            if let Some(hit) = self.implemented_for(bound, class.name, method)? {
                return self.beside_declared(link(hit, SymbolLinkStrategy::DiBinding)?, class, method).map(Some);
            }
        }
        if let Some(hit) = self.only_implementation_member(site.file, &point, class, method)? {
            return self.beside_declared(link(hit, SymbolLinkStrategy::InterfaceRedirect)?, class, method).map(Some);
        }

        // A value of the type never answers with the members of its class object; one of a base may be meant.
        let own = match self.own_units_part(site.file, class, method)? {
            Some(hit) => Some(hit),
            None => self.member_of(class, method, Some(site.file), MemberSide::Instance, !point.class_side)?,
        };
        if let Some(hit) = own {
            let unseen = self.nearer_overload_unseen(site.file, TypeRef { file: hit.file, ..class }, method, fit)?;
            return if unseen { Ok(None) } else { own_or_through(hit).map(Some) };
        }
        // `club.Kit()` builds the class that the receiver's class nests.
        if let Some(inner) = self.nested_class_member(class, method, false)? {
            let count = fit.and_then(|fit| fit.count);
            return self.nested_construction(site, inner, count, Confidence::Inferred, SymbolLinkStrategy::Constructor).map(Some);
        }
        // A type that is defined over an interface declares no method of its own: the call runs that of the interface.
        if let Some(over) = self.interface_at(class.file, class.name).and_then(|interface| interface.over) {
            if let Some(hit) = self.instance_member(over, method, None)? {
                return on_type(hit).map(Some);
            }
        }
        if let Some(hit) = self.extension_method_for(site.file, class.name, Some(class.file), method, point.by_owner)? {
            return on_type(hit).map(Some);
        }
        // A type of a library that the project only makes conform to an interface has what the interface requires itself.
        let bases = self.base_chain(class)?;
        if let Some(hit) = self.implemented_method(&bases, method, Some(site.file), self.library_type_only_extended(class))? {
            return through_type(hit).map(Some);
        }
        // The point is an extension of a library's type: every part of that type is asked, then those of its supertypes.
        if self.class_info(class).is_some_and(|class| is_type_part(self.run, class)) {
            return self.library_type_member(site.file, class.name, method, fit)?.map(on_type).transpose();
        }
        // The bases of a class of the project may end in a class of a library, which the project may add to.
        let top = bases.last().copied().unwrap_or(class);
        let base = self.class_info(top).and_then(|class| class.extends).map_or("", |written| bare_class_name(self.run.text(written)));
        if base.is_empty() || base == self.run.texts.get(top.name) {
            return Ok(None);
        }
        self.library_type_member(site.file, self.run.texts.keep(base), method, fit)?.map(through_type).transpose()
    }

    /// The same for a type that the project does not declare: what a container binds to its name, or what the project adds to
    /// it.
    fn link_through_outside_type(self, site: Site<'m>, point: Point, method: Text, fit: Option<&Fit>) -> Res<Option<Link>> {
        let link = |hit: Hit, strategy| self.make_link(site, hit, Confidence::Inferred, strategy).map(Some);
        if let Some(bound) = self.bound_implementation(site.file, &point)? {
            if let Some(hit) = self.implemented_for(bound, point.type_name, method)? {
                return link(hit, SymbolLinkStrategy::DiBinding);
            }
        }
        let extension = self.extension_method_for(site.file, point.type_name, None, method, false)?;
        let hit = match extension {
            Some(hit) => Some(hit),
            None => self.library_type_member(site.file, point.type_name, method, fit)?,
        };
        hit.map_or(Ok(None), |hit| link(hit, SymbolLinkStrategy::Injection))
    }

    /// The method of the one class that a value of the interface, or of the abstract class, can be. A double of a test counts
    /// for a test only. It is none where the implementation is the class that calls (a decorator holds another one of its own
    /// interface), and where an interface that extends this one has implementations of its own.
    fn only_implementation_member(self, from: FileId, point: &Point, class: TypeRef, method: Text) -> Res<Option<Hit>> {
        let Some(interface) = self.interface_at(class.file, class.name) else { return self.only_concrete_member(from, point, class, method) };
        let for_test = self.is_test_support(from);
        let Some(one) = only(interface.impls.iter().filter(|one| for_test || !self.is_test_support(one.file))) else { return Ok(None) };
        let class_of = TypeRef { name: one.class, file: one.file };
        if one.class == point.consumer
            || !self.namesake_overrides(class_of, one.twin_key, method)?.is_empty()
            || self.implemented_below(interface, one, for_test, &mut Vec::new())?
        {
            return Ok(None);
        }
        let found = TypeRef { name: one.twin_key.unwrap_or(one.class), file: one.file };
        if let Some(hit) = self.implemented_for(found, class.name, method)? {
            return Ok(Some(hit));
        }
        // An implementation without the member is an abstract base: the call runs in the one class below it that has it.
        self.override_below(found, method, for_test)
    }

    /// The method that the one class below an abstract one has, whether it writes it or inherits it. It is none where the
    /// abstract class itself has that very method: then the call says nothing of the class below.
    fn only_concrete_member(self, from: FileId, point: &Point, class: TypeRef, method: Text) -> Res<Option<Hit>> {
        if !self.class_info(class).is_some_and(|class| class.r#abstract(self.run.model()).is_some()) {
            return Ok(None);
        }
        let concrete = self.concrete_below(class, self.is_test_support(from))?;
        let Some(one) = only(concrete).filter(|one| self.plain(one.name) != point.consumer) else { return Ok(None) };
        let hit = self.instance_member(one, method, None)?;
        let declared = self.instance_member(class, method, None)?;
        Ok(hit.filter(|hit| declared.is_none_or(|declared| (hit.file, hit.symbol) != (declared.file, declared.symbol))))
    }

    /// The method that the class writes for the interface by its name, else the one that it has.
    fn implemented_for(self, class: TypeRef, interface: Text, method: Text) -> Res<Option<Hit>> {
        match self.explicit_implementation(class, interface, method) {
            Some(hit) => Ok(Some(hit)),
            None => self.instance_member(class, method, None),
        }
    }

    /// The link to an implementation. The caller still depends on what the declared type states of the method: that is a
    /// reference of its own, beside the links of the calls (`throughDeclared`).
    fn beside_declared(self, link: Link, class: TypeRef, method: Text) -> Res<Link> {
        if class.file == link.target_file || class.file == link.source_file {
            return Ok(link);
        }
        let declared = self.instance_member(class, method, None)?;
        if let Some(declared) = declared.filter(|declared| declared.file != link.target_file) {
            let link = Link {
                target_file: declared.file,
                target_symbol: declared.symbol,
                target_line: declared.line,
                strategy: SymbolLinkStrategy::Injection,
                relation: SymbolLinkRelation::Reference,
                ..link
            };
            self.caches.calls.extra.borrow_mut().push(Made { link, call: None });
        }
        Ok(link)
    }

    /// `symbol.startsWith(`${class}.`)`
    pub(crate) fn is_member_of(self, symbol: Text, class: Text) -> bool {
        self.run.texts.get(symbol).strip_prefix(self.run.texts.get(class)).is_some_and(|rest| rest.starts_with('.'))
    }

    /// The method that a call on the class runs, where `near` is the file of the call if it is known.
    pub(super) fn member_of(self, class: TypeRef, method: Text, near: Option<FileId>, side: MemberSide, class_level: bool) -> Res<Option<Hit>> {
        self.find_method_in_class(class.name, class.file, method, near, side, class_level)
    }

    /// `plainSymbol`, as a text of the run.
    pub(super) fn plain(self, symbol: Text) -> Text {
        let written = self.run.texts.get(symbol);
        match plain_symbol(written) {
            std::borrow::Cow::Borrowed(plain) if plain.len() == written.len() => symbol,
            plain => self.run.texts.keep(&plain),
        }
    }
}
