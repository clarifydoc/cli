//! Which place a name in a function means.
//!
//! The question has effects: it numbers the places that it meets, and notes what outlives a run and what an object is given. So
//! it is asked in the order of the TypeScript, and as often.

use super::arrivals::Lasting;
use super::bindings::type_of_name;
use super::keys::{Cell, CellKey};
use super::scopes::{Named, ScopeId};
use super::solver::Solver;
use crate::tables::TypeRef;
use crate::Res;
use link_api::Text;
use model::{says, FileId, PropertyInfo};

/// How many classes above one are asked, and how many above the one that declares an event.
const MOST_BASES: usize = 16;

/// What a name stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Base {
    /// A local or a parameter, of the function or of one around it.
    Local(CellKey),
    /// A name of a module; `namespace`: all that the file gives out.
    Module { file: FileId, name: Text, namespace: bool },
}

/// Whether the name means the object that a method runs on.
pub(super) fn is_receiver(name: &str) -> bool {
    matches!(name, "this" | "self")
}

impl<'m> Solver<'_, '_, '_, 'm> {
    /// The property that a class or the nearest one above it has by the name, with the class that declares it.
    fn property(&self, class: TypeRef, name: Text) -> Res<Option<(TypeRef, &'m PropertyInfo)>> {
        let (model, mut at) = (self.cx.run.model(), Some(class));
        for _ in 0..MOST_BASES {
            let Some(class) = at else { break };
            let declared = self.host.class_at(class.file, class.name);
            if let Some(property) = declared.and_then(|class| class.of(model).properties.of(model).iter().find(|property| property.name == name)) {
                return Ok(Some((class, property)));
            }
            at = self.host.parent_of(class.file, class.name)?;
        }
        Ok(None)
    }

    fn declares_event(&self, class: TypeRef, name: Text) -> bool {
        let model = self.cx.run.model();
        let events = self.host.class_at(class.file, class.name).and_then(|class| class.of(model).events(model));
        events.is_some_and(|events| events.of(model).iter().any(|event| *event == name))
    }

    /// The place of a member: with the class that declares it, the named one or one above it, else with the named one. The place
    /// of an event is that of its nearest declarer, and holds too what was put into it through a type above that declares it.
    /// It is `fieldCell` of `solve`.
    pub(super) fn field_cell(&mut self, class: TypeRef, member: Text) -> Res<Cell> {
        let key = |class: TypeRef| CellKey::Field { file: class.file, class: class.name, member };
        let (model, mut at) = (self.cx.run.model(), Some(class));
        for _ in 0..MOST_BASES {
            let Some(class) = at else { break };
            let declared = self.host.class_at(class.file, class.name);
            if declared.is_some_and(|class| class.of(model).properties.of(model).iter().any(|property| property.name == member)) {
                return Ok(self.cells.of(key(class)));
            }
            if self.declares_event(class, member) {
                let (own, mut above) = (self.cells.of(key(class)), self.host.parent_of(class.file, class.name)?);
                for _ in 0..MOST_BASES {
                    let Some(up) = above else { break };
                    if self.declares_event(up, member) {
                        let from = self.cells.of(key(up));
                        self.graph.add_edge(from, own, None);
                    }
                    above = self.host.parent_of(up.file, up.name)?;
                }
                return Ok(own);
            }
            at = self.host.parent_of(class.file, class.name)?;
        }
        Ok(self.cells.of(key(class)))
    }

    /// The type that the property of the class, or of one above it, is declared with.
    /// It is `propertyTypeOf` of `solve`.
    fn property_type(&self, class: TypeRef, name: Text) -> Res<Option<Text>> {
        Ok(self.property(class, name)?.and_then(|(_, property)| property.r#type).map(Text::from))
    }

    /// It is `baseOf` of `solve`.
    fn base_of(&self, scope: ScopeId, name: Text) -> Res<Option<Base>> {
        let (cx, scopes, bindings) = (self.cx, self.scopes, self.bindings);
        let local = |scope: ScopeId| {
            let (file, owner) = scopes.get(scope).owner();
            Ok(Some(Base::Local(CellKey::Local { file, owner, name })))
        };
        if bindings.binds(cx, scopes, scope, name) {
            return local(scope);
        }
        if let Some(outer) = bindings.enclosing_binder(cx, scopes, scope, name) {
            return local(outer);
        }
        let file = scopes.get(scope).file;
        let imported = self.host.imported_binding(file, name)?;
        // An imported name is that of the other file where the code of this one only stores functions into it. One to which it
        // gives a value of its own (`handler = wrap(handler)`) is bound again here.
        if (imported.is_none() || bindings.module_rebinds(file, name)) && bindings.module_binds(file, name) {
            return Ok(Some(Base::Module { file, name, namespace: false }));
        }
        Ok(imported.map(|of| Base::Module { file: of.file, name: of.name, namespace: of.namespace }))
    }

    /// The class that the root of a path stands for: that of the receiver, of a typed local or parameter, the declared type of a
    /// name of the module, or a class that is named as written.
    /// It is `ownerOf` of `solve`.
    fn owner_of_root(&self, scope: ScopeId, root: Text) -> Res<Option<TypeRef>> {
        let (cx, file) = (self.cx, self.scopes.get(scope).file);
        if is_receiver(cx.run.texts.get(root)) {
            return Ok(self.scopes.class_name(cx, scope).map(|name| TypeRef { file, name }));
        }
        let Some(base) = self.base_of(scope, root)? else {
            return self.host.class_of_type(file, self.bindings.module_type(cx, file, root).unwrap_or(root));
        };
        if let Some(written) = type_of_name(cx, self.scopes.function(cx.run.model(), scope), root) {
            return self.host.class_of_type(file, written);
        }
        let Base::Module { file, name, .. } = base else { return Ok(None) };
        self.bindings.module_type(cx, file, name).map_or(Ok(None), |written| self.host.class_of_type(file, written))
    }

    /// The class that a property of the class, or of one above it, is declared to hold.
    /// It is `propertyOwner` of `solve`.
    fn property_owner(&self, class: TypeRef, name: Text) -> Res<Option<TypeRef>> {
        match self.property(class, name)? {
            Some((class, PropertyInfo { r#type: Some(written), .. })) if says(*written) => self.host.class_of_type(class.file, (*written).into()),
            _ => Ok(None),
        }
    }

    /// The place of a member that a path of a value of the class leads to: each step is the declared type of the property before
    /// it. A property whose type is written in place keeps the rest of the path as one member of the class that declares it. So
    /// everybody who reads or writes a typed member comes to one place.
    /// It is `typedMember` of `solve`.
    fn typed_member(&mut self, class: TypeRef, steps: &[&str], member: &str) -> Res<Option<Cell>> {
        let (texts, mut at) = (&self.cx.run.texts, class);
        for (n, step) in steps.iter().enumerate() {
            let step = texts.keep(step);
            if let Some(next) = self.property_owner(at, step)? {
                at = next;
                continue;
            }
            if self.property_type(at, step)?.is_none() {
                return Ok(None);
            }
            let rest = [&steps[n..], &[member]].concat().join(".");
            return self.field_cell(at, texts.keep(&rest)).map(Some);
        }
        self.field_cell(at, texts.keep(member)).map(Some)
    }

    /// The place of a member of a value of the class. An element (`[]`) stays as it is written.
    /// It is `memberCell` of `solve`.
    pub(super) fn member_cell(&mut self, class: TypeRef, member: Text) -> Res<Cell> {
        let written = self.cx.run.texts.get(member);
        if !written.contains('[') {
            if let Some((path, last)) = written.rsplit_once('.') {
                let steps: Vec<&str> = path.split('.').collect();
                if let Some(cell) = self.typed_member(class, &steps, last)? {
                    return Ok(cell);
                }
            }
        }
        self.field_cell(class, member)
    }

    /// The one other file of the package that binds the name. Two settle nothing.
    /// It is `packageOwner` of `solve`.
    fn package_owner(&mut self, file: FileId, name: Text) -> Res<Option<FileId>> {
        if let Some(known) = self.package_owners.get(&(file, name)) {
            return Ok(*known);
        }
        let files = self.host.shared_module_files(file)?;
        let mut owners = files.iter().filter(|file| self.bindings.module_binds(**file, name));
        let owner = owners.next().copied().filter(|_| owners.next().is_none());
        self.package_owners.insert((file, name), owner);
        Ok(owner)
    }

    fn lasts(&self, scope: ScopeId, name: Text) -> Lasting {
        if self.bindings.is_parameter(self.cx, self.scopes, scope, name) {
            Lasting::Yes
        } else {
            Lasting::Maybe
        }
    }

    /// What storing into the place says of it. Of a member's place [`Solver::cell_of`] said it already.
    /// It is `noteStore` of `solve`.
    pub(super) fn note_store(&mut self, scope: ScopeId, named: Named, to: Cell) {
        if named.kept {
            self.lasting.insert(to, Lasting::Yes);
        } else if named.into && named.member.is_none() && !self.lasting.contains_key(&to) {
            self.lasting.insert(to, self.lasts(scope, named.name));
        }
    }

    /// The place that the name means in the function. `None` where it means nothing that is known.
    /// It is `cellOf` of `solve`.
    pub(super) fn cell_of(&mut self, scope: ScopeId, named: Named) -> Res<Option<Cell>> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let (Named { name, member, .. }, file) = (named, self.scopes.get(scope).file);
        let of_module = |file| CellKey::Module { file, name: member.map_or(name, |member| texts.member(name, member)) };
        if named.package {
            let owner = self.package_owner(file, name)?;
            return Ok(owner.map(|owner| self.cells.of(of_module(owner))));
        }
        // The file's own binding, never an imported one, whatever the function binds.
        if named.module == Some(true) {
            return Ok(self.bindings.module_binds(file, name).then(|| self.cells.of(of_module(file))));
        }
        let Some(member) = member else {
            let key = self.base_of(scope, name)?.map(|base| match base {
                Base::Local(key) => key,
                Base::Module { file, name, .. } => CellKey::Module { file, name },
            });
            return Ok(key.map(|key| self.cells.of(key)));
        };
        if let Some(at) = named.positional {
            return self.positional_cell(scope, name, at);
        }
        let written = texts.get(name);
        if is_receiver(written) {
            return self.own_member(scope, name, member).map(Some);
        }
        if let Some((root, path)) = written.split_once('.') {
            let Some(owner) = self.owner_of_root(scope, texts.keep(root))? else { return Ok(None) };
            let steps: Vec<&str> = path.split('.').collect();
            return self.typed_member(owner, &steps, texts.get(member));
        }
        let Some(base) = self.base_of(scope, name)? else { return self.unbound_member(scope, named, member) };
        let base = match base {
            Base::Module { file, namespace: true, .. } => return Ok(Some(self.cells.of(CellKey::Module { file, name: member }))),
            Base::Module { file, name, .. } => return Ok(Some(self.cells.of(CellKey::Module { file, name: texts.member(name, member) }))),
            Base::Local(key) => key,
        };
        if let Some(written) = type_of_name(cx, self.scopes.function(cx.run.model(), scope), name) {
            if let Some(owner) = self.host.class_of_type(file, written)? {
                return self.member_cell(owner, member).map(Some);
            }
        }
        // The member of a local without a type is the function's own.
        let own = self.cells.of(base.member(cx, member));
        if !self.lasting.contains_key(&own) {
            self.lasting.insert(own, self.lasts(scope, name));
        }
        if !texts.get(member).contains('[') {
            let members = self.members.entry(base).or_default();
            if !members.iter().any(|(_, cell)| *cell == own) {
                members.push((member, own));
            }
        }
        Ok(Some(own))
    }

    /// The field that an element of an initializer without names fills: by the declared order of the fields, never past the
    /// last one.
    fn positional_cell(&mut self, scope: ScopeId, name: Text, (index, count): (u32, u32)) -> Res<Option<Cell>> {
        if self.base_of(scope, name)?.is_some() {
            return Ok(None);
        }
        let Some(owner) = self.host.class_of_type(self.scopes.get(scope).file, name)? else { return Ok(None) };
        let model = self.cx.run.model();
        let class = self.host.class_at(owner.file, owner.name).map(|class| class.of(model)).filter(|class| class.field_order(model).is_some());
        let fields = class.map_or(&[][..], |class| class.properties.of(model));
        match fields.get(index as usize) {
            Some(field) if count as usize <= fields.len() => self.field_cell(owner, field.name.into()).map(Some),
            _ => Ok(None),
        }
    }

    /// The place of a member of the object that the function runs on. Outside a class it is the function's own.
    fn own_member(&mut self, scope: ScopeId, name: Text, member: Text) -> Res<Cell> {
        let (cx, of) = (self.cx, self.scopes.get(scope));
        let (model, (file, owner)) = (cx.run.model(), of.owner());
        let Some(class) = of.class.map(|class| class.of(model)) else {
            let own = self.cells.of(CellKey::Local { file, owner, name }.member(cx, member));
            self.lasting.insert(own, Lasting::Yes);
            return Ok(own);
        };
        // A method that is defined outside its class sits on a stub of it: its fields are those of the class that declares them.
        let declaring = if class.extension.is_some() { self.host.class_of_type(file, cx.run.class_name(class))? } else { None };
        let own = || self.scopes.class_name(cx, scope).map(|name| TypeRef { file, name });
        let class = declaring.or_else(own).unwrap_or(TypeRef { file, name: cx.run.class_name(class) });
        self.field_cell(class, member)
    }

    /// The place of a member of what no function and no module binds: a property of the class around the function that is read by
    /// its bare name, whose type owns the member, or a class of the project, whose own member it is.
    fn unbound_member(&mut self, scope: ScopeId, named: Named, member: Text) -> Res<Option<Cell>> {
        let (cx, file) = (self.cx, self.scopes.get(scope).file);
        let of_property = match self.scopes.class_name(cx, scope).filter(|_| named.field) {
            Some(class) => self.property_type(TypeRef { file, name: class }, named.name)?.and_then(Text::said),
            None => None,
        };
        let owner = match of_property.or((!named.field).then_some(named.name)) {
            Some(written) => self.host.class_of_type(file, written)?,
            None => None,
        };
        owner.map(|owner| self.field_cell(owner, member)).transpose()
    }
}
