//! A name that is handed on where it cannot be a class: the file still depends on the class that is called so.

use crate::calls::Place;
use crate::visible::packages::project_of;
use crate::{Cx, InFile, Link, Res, Site, TypeRef};
use link_api::Text;

use model::{ClassInfo, PropertyInfo, SymbolLinkRelation, SymbolLinkStrategy};

impl<'m> Cx<'_, 'm> {
    /// The reference onto the class of another file that `link` found by the name, and never onto its constructor. The name is
    /// a parameter, a local, a field or a property that is declared with a type of its own name, or the site only names the
    /// class and no such member hides it. Nothing where the name has another type, or one that is not known.
    // port: src/core/symbol-linker.ts#typeReference@c52fc0ee3fa5
    pub(super) fn type_reference(self, site: Site<'m>, link: Link) -> Res<Option<Link>> {
        let (run, model, file) = (self.run, self.run.model(), site.file);
        let class_part = run.texts.get(link.target_symbol).split('.').next();
        let Some(name) = class_part.and_then(|name| run.texts.find(name)) else { return Ok(None) };
        let consumer = self.caller_class_at(file, site.symbol, site.line)?.unwrap_or(Text::EMPTY);
        let held = self.scoped_name(Place { file, symbol: site.symbol, consumer }, site.name, 0, None)?;
        if held.is_none() && (self.member_hides(site, consumer)? || site.call.name_only(model).is_none()) {
            return Ok(None);
        }
        let target_file = held.map_or(Some(link.target_file), |held| held.type_file);
        let Some(target_file) = target_file.filter(|target| *target != file) else { return Ok(None) };
        // Of two classes of the name in one file the declared type says which, where it tells them apart. Else it is the one
        // that the link lies in.
        let plain = target_file == link.target_file && held.is_none_or(|held| held.type_name == name);
        let around = |class: &ClassInfo| class.line <= link.target_line && link.target_line <= class.end_line;
        let mut parts = plain.then(|| self.class_parts_named(target_file).of(name).map(|class| class.of(model))).into_iter().flatten();
        let class = parts.find(|class| around(class)).or_else(|| self.class_info(TypeRef { name: held?.type_name, file: target_file }));
        Ok(class.filter(|class| run.class_name(class) == name).map(|class| Link {
            target_file,
            target_symbol: name,
            target_line: class.line,
            target_column: None,
            strategy: SymbolLinkStrategy::Reference,
            relation: SymbolLinkRelation::Reference,
            ..link
        }))
    }

    /// Whether the name is a parameter of the caller or a field of its class, so that it is not the class of the name.
    fn member_hides(self, site: Site<'m>, consumer: Text) -> Res<bool> {
        let (model, file) = (self.run.model(), site.file);
        let owner = self.class_of(TypeRef { name: consumer, file });
        let caller = self.find_enclosing_callable(site, site.symbol)?;
        if caller.is_some_and(|caller| caller.of(model).params.of(model).iter().any(|param| param.name == site.name)) {
            return Ok(true);
        }
        let Some(owner) = owner else { return Ok(false) };
        for part in std::iter::once(owner).chain(self.other_parts(owner, file)) {
            // The other parts are asked for in the file of the caller too.
            if self.declared_field((file, part), site.name)?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The field of the name as it is declared: the class's own, that of the file which declares a class whose members this one
    /// only defines, else that of an ancestor.
    // port: src/core/symbol-linker.ts#declaredField@a321ebc9733f
    pub(super) fn declared_field(self, (file, class): InFile<ClassInfo>, name: Text) -> Res<Option<&'m PropertyInfo>> {
        let model = self.run.model();
        let field = |class: &'m ClassInfo| class.properties.of(model).iter().find(|property| property.name == name);
        let info = class.of(model);
        if let Some(own) = field(info) {
            return Ok(Some(own));
        }
        let (at, class) = match info.extension {
            Some(_) => self.declaring_class((file, class))?.unwrap_or((file, class)),
            None => (file, class),
        };
        match field(class.of(model)) {
            Some(own) => Ok(Some(own)),
            None => self.inherited_field((at, class), name),
        }
    }

    /// The declaration of a class whose members are defined apart: in the header that one of them pairs with, else where a class
    /// of the name is found.
    fn declaring_class(self, (file, class): InFile<ClassInfo>) -> Res<Option<InFile<ClassInfo>>> {
        let (run, model) = (self.run, self.run.model());
        let (name, methods) = (run.class_name(class.of(model)), class.of(model).methods.of(model));
        let at = match methods.iter().find_map(|method| method.paired_with(model)) {
            Some(paired) => run.file(run.text(paired.of(model).file)),
            None => self.locate_class(name, file, project_of(run, file))?,
        };
        let declares = |at| self.class_parts_named(at).of(name).find(|class| class.of(model).extension.is_none());
        Ok(at.and_then(|at| Some((at, declares(at)?))))
    }
}
