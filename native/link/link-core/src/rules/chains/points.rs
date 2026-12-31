//! What a receiver is: its head as the caller sees it, then each step after that.

use super::declared::{is_self_head, joined};
use super::results::value_of;
use super::walk::literals_for;
use super::MAX_STATED_PATH;
use crate::basics::limits::MAX_RECEIVER_CHAIN;
use crate::calls::{PackageCall, Receiver};
use crate::tables::class_key;
use crate::visible::packages::project_of;
use crate::{Cx, Link, Literals, Place, Point, Res, Segment, Site, Told, TypeRef};
use link_api::Text;
use link_shared::written::is_capitalized;
use model::{said, ClassInfoKind, FileId, Str, SymbolLinkRelation};

/// What the head of a receiver is, and how many steps that took.
type Head = (Option<Point>, usize);

/// The question that every way to read a head is given.
#[derive(Clone, Copy)]
struct Asked<'a> {
    place: Place,
    receiver: &'a [Segment],
    depth: u32,
    awaited: bool,
    literals: Option<&'a Literals>,
}

/// How many steps from `from` on are names with a capital first letter.
fn end_of_names(cx: Cx, receiver: &[Segment], from: usize) -> usize {
    let names = receiver[from..].iter().take_while(|step| !step.call && is_capitalized(cx.run.texts.get(step.name)));
    from + names.count()
}

impl<'m> Cx<'_, 'm> {
    /// The name of the receiver's type, and whether the project declares it. `None` where the receiver has no type.
    // port: src/core/symbol-linker.ts#chainReceiverType@1b2d09680647
    pub(crate) fn chain_receiver_type(self, site: Site<'m>) -> Res<Option<(Text, bool)>> {
        let Some(receiver) = self.call_receiver(site, self.run.language_of(site.file)) else { return Ok(None) };
        if receiver.len() < 2 || receiver.len() > MAX_RECEIVER_CHAIN + 1 || self.receiver_cut_name(site) {
            return Ok(None);
        }
        let place = Place::of(self.run, site);
        let point = self.chain_point(place, &receiver, 0, false, None, None)?;
        let Some(point) = point.filter(|point| point.type_name != Text::EMPTY) else { return Ok(None) };
        let of_project = match point.type_file {
            Some(file) => self.tables.class_at.has(file, self.declared_type_name(file, point.type_name)?),
            None => false,
        };
        Ok(Some((point.type_name, of_project)))
    }

    /// Whether the first step of a call that lost its receiver is that receiver: a local or a parameter of the caller with the
    /// caller's own class as its type. The step is then a member of that class.
    // port: src/core/symbol-linker.ts#cutHeadIsReceiver@e7183e02419b
    pub(crate) fn cut_head_is_receiver(self, site: Site<'m>, head: Segment) -> bool {
        let (run, model) = (self.run, self.run.model());
        if site.receiver_cut(model).is_none() || head.call || head.ctor {
            return false;
        }
        let consumer = Place::of(run, site).consumer;
        if consumer == Text::EMPTY {
            return false;
        }
        let Some(caller) = self.enclosing_callable(site.file, site.symbol) else { return false };
        let language = run.language_of(site.file);
        let key = self.name_key(language, head.name);
        let is_own = |name: Str, written: Option<Str>| {
            self.name_key(language, name.into()) == key
                && written.and_then(said).is_some_and(|written| self.receiver_type_name(Some(run.text(written)), language, false) == Some(consumer))
        };
        self.locals_in_sight(site.symbol, caller).any(|local| is_own(local.name, Some(local.r#type)))
            || caller.of(model).params.of(model).iter().any(|param| is_own(param.name, param.r#type))
    }

    /// What the receiver is. `depth` counts the calls that were followed to type a local. `awaited` says that the value is
    /// awaited: its last call gives what its task resolves to. `branches` takes the types that the branches of the head give
    /// it, where they differ.
    // port: src/core/symbol-linker.ts#chainPoint@59adc0fcc519
    pub(crate) fn chain_point(
        self,
        place: Place,
        receiver: &[Segment],
        depth: u32,
        awaited: bool,
        branches: Option<&mut Vec<Point>>,
        literals: Option<&Literals>,
    ) -> Res<Option<Point>> {
        let Some(head) = receiver.first() else { return Ok(None) };
        let asked = Asked { place, receiver, depth, awaited, literals };
        let (point, taken) = if head.ctor {
            (self.instance_point(head.name, place.file, place.consumer, false)?, 1)
        } else if receiver.len() >= 2 && !head.call && is_self_head(self, head.name) {
            self.point_of_self(asked)?
        } else if head.call {
            self.point_of_call(asked)?
        } else {
            self.point_of_name(asked, branches)?
        };
        let behind = literals.map(|literals| literals.behind(taken));
        self.walk_chain(point, &receiver[taken..], awaited, behind.as_ref(), Some(self.run.language_of(place.file)))
    }

    /// What a member is that is read off the caller's own object. In an extension function that object is what it extends.
    fn point_of_self(self, asked: Asked) -> Res<Head> {
        let Asked { place, receiver, depth, literals, .. } = asked;
        let Place { file, symbol, consumer } = place;
        let (own, after) = (receiver[1], receiver.get(2));
        let outside_class = consumer == Text::EMPTY;
        let extended = if outside_class { self.receiver_point(file, self.enclosing_callable(file, symbol))? } else { None };
        let mut point = None;
        // A member that the function itself states the type of: what `this` is was read from an object.
        if extended.is_none() && outside_class && !own.call {
            let path = joined(self, &receiver[..2], ".");
            point = self.scoped_name(place, self.run.texts.keep(&path), depth, None)?;
        }
        let own_class = self.own_class(file, consumer).then_some(TypeRef { name: consumer, file });
        // The method states what entering its result gives.
        if let Some(after) = after.filter(|after| own.call && after.call && self.has_result_hops()) {
            let owner = match extended {
                Some(point) => point.class(),
                None => own_class,
            };
            let hit = owner.map(|owner| self.instance_member(owner, own.name, None)).transpose()?.flatten();
            if let Some(hit) = hit {
                let def = self.definition_of(hit).copied();
                if let Some(entered) = self.result_hop_point(hit.file, def, after, consumer)? {
                    return Ok(if entered.type_file.is_some() { (Some(entered), 3) } else { self.or_wrapped(asked, Some(entered), 3)? });
                }
            }
        }
        if point.is_none() {
            point = match extended {
                Some(extended) if own.call => self.method_result(extended, own.name, false, None, literals_for(literals, 1))?,
                Some(extended) => {
                    let key = self.name_key(self.run.language_of(file), own.name);
                    match extended.class().and_then(|class| self.member_type_at(class, key)) {
                        Some(member) => Some(member),
                        None => self.reader_result(extended, own.name)?,
                    }
                }
                None if own.call => self.own_method_result((file, consumer), own.name, false, literals_for(literals, 1), None)?,
                None => self.own_member_read(place, own_class, own.name)?,
            };
        }
        self.or_wrapped(asked, point, 2)
    }

    /// The point of the caller's own member, else what the step after it takes out of the wrapper that the member declares.
    fn or_wrapped(self, asked: Asked, point: Option<Point>, taken: usize) -> Res<Head> {
        if point.is_some_and(|point| point.type_file.is_some()) {
            return Ok((point, taken));
        }
        let wrapped = self.wrapped_head(asked.place, asked.receiver[1].name, asked.receiver.get(2), true)?;
        Ok(if wrapped.is_some() { (wrapped, 3) } else { (point, taken) })
    }

    /// What a member of the caller's class is that is read without a call.
    fn own_member_read(self, place: Place, own_class: Option<TypeRef>, name: Text) -> Res<Option<Point>> {
        let Place { file, consumer, .. } = place;
        let mut point = self.own_member(file, consumer, name, None);
        if let (None, Some(class)) = (point, own_class) {
            point = self.reader_result(Point::of_type(class.name, Some(class.file), Text::EMPTY, consumer), name)?;
        }
        if point.is_none() {
            point = self.nested_class_read(TypeRef { name: consumer, file }, name, consumer)?;
        }
        match point {
            Some(point) => Ok(Some(point)),
            None => self.global_member(file, name),
        }
    }

    /// What a call without a receiver gives: a method of the caller's class, a new value of a class, or a function that the
    /// file imports or has itself.
    fn point_of_call(self, asked: Asked) -> Res<Head> {
        let Asked { place, receiver, depth, literals, .. } = asked;
        let Place { file, symbol, consumer } = place;
        let head = receiver[0];
        let awaited = asked.awaited && receiver.len() == 1;
        // The function states what entering its result gives.
        if let Some(after) = receiver.get(1).filter(|after| after.call && self.has_result_hops()) {
            if let Some(called) = self.called_function(file, symbol, head.name)? {
                if let Some(entered) = self.result_hop_point(called.file, Some(called.def), after, consumer)? {
                    return Ok((Some(entered), 2));
                }
            }
        }
        // A class that the caller's class nests is reached through that class or its object, never by the bare name.
        let nested_only = consumer != Text::EMPTY && self.nested_class_member(TypeRef { name: consumer, file }, head.name, false)?.is_some();
        let mut point = None;
        if !nested_only && (self.own_class(file, consumer) || !self.arguments_misfit(place, head)?) {
            point = self.own_method_result((file, consumer), head.name, awaited, literals_for(literals, 0), Some(symbol))?;
        }
        if point.is_none() {
            point = self.instance_point(head.name, file, consumer, true)?;
        }
        if point.is_none() {
            point = self.imported_function_result(place, head, awaited)?;
        }
        if point.is_none() && (depth > 0 || (self.own_class_lacks(file, consumer, head.name)? && !self.arguments_misfit(place, head)?)) {
            point = self.same_file_function_result(place, head, awaited)?;
        }
        if point.is_none() {
            point = self.pass_through_result(place, head, depth)?;
        }
        // A member of the object that the function returns.
        if let (None, Some(member)) = (point, receiver.get(1).filter(|member| !member.call)) {
            if let Some(called) = self.called_function(file, symbol, head.name)? {
                point = self.returned_member_point(called.file, Some(called.def), member.name, consumer)?;
            }
            if point.is_some() {
                return Ok((point, 2));
            }
        }
        Ok((point, 1))
    }

    /// What a name is: a local, a parameter, a field or a variable of the file, else a class or a package.
    fn point_of_name(self, asked: Asked, branches: Option<&mut Vec<Point>>) -> Res<Head> {
        let Asked { place, receiver, depth, .. } = asked;
        let texts = &self.run.texts;
        let head = receiver[0];
        if let Some(wrapped) = self.wrapped_head(place, head.name, receiver.get(1), false)? {
            return Ok((Some(wrapped), 2));
        }
        // A member of an inline object type is a local that has its whole path as the name. The longest one counts.
        let stated = self.longest_stated_path(place, receiver);
        let (point, taken) = match stated {
            Some(taken) => (self.scoped_name(place, texts.keep(&joined(self, &receiver[..taken], ".")), depth, None)?, taken),
            None => (self.scoped_name(place, head.name, depth, branches)?, 1),
        };
        if point.is_some() {
            return Ok((point, taken));
        }
        if let Some(found) = self.qualified_variable(place, receiver)? {
            return Ok(found);
        }
        let name = texts.get(head.name);
        let is_class = is_capitalized(name.strip_prefix("::").unwrap_or(name));
        // Only with a call on the path: a call of a class by its path is linked by the class.
        let names = end_of_names(self, receiver, 1);
        if is_class && names > 1 && names < receiver.len() {
            let path = joined(self, &receiver[..names], "::");
            if let Told::Is(class) = self.lexical_path(&path, place.file, project_of(self.run, place.file), &self.tables.class_at)? {
                return Ok((Some(value_of(class, place.consumer)), names));
            }
        }
        if let Some(found) = self.class_by_package_path(place, receiver) {
            return Ok(found);
        }
        if let Some(found) = self.class_behind_prefix(asked)? {
            return Ok(found);
        }
        if is_class {
            if let Some(found) = self.class_at_head(asked, taken)? {
                return Ok(found);
            }
        }
        Ok(self.package_call(place, receiver, taken)?.unwrap_or((None, taken)))
    }

    fn longest_stated_path(self, place: Place, receiver: &[Segment]) -> Option<usize> {
        let without_call = receiver.iter().take(MAX_STATED_PATH).take_while(|step| !step.call).count();
        (2..=without_call).rev().find(|taken| self.stated_member_local(place.file, place.symbol, &joined(self, &receiver[..*taken], ".")))
    }

    /// A variable that a namespace declares, by its qualified name (`League::TABLE`).
    fn qualified_variable(self, place: Place, receiver: &[Segment]) -> Res<Option<Head>> {
        if !is_capitalized(self.run.texts.get(receiver[0].name)) || !self.has_qualified_bindings() {
            return Ok(None);
        }
        let without_call = receiver.iter().take_while(|step| !step.call).count();
        for taken in (2..=without_call).rev() {
            let name = self.run.texts.keep(&joined(self, &receiver[..taken], "::"));
            let point = self.module_binding_point(place.file, place.consumer, name, None)?;
            if point.is_some() {
                return Ok(Some((point, taken)));
            }
        }
        Ok(None)
    }

    fn has_qualified_bindings(self) -> bool {
        let (run, model) = (self.run, self.run.model());
        *self.caches.rules.chains.has_qualified_bindings.get_or_init(|| {
            let qualified = |name: Str| run.text(name).contains("::");
            let mut bindings = run.files().iter().flat_map(|file| file.module_bindings(model).unwrap_or_default().of(model));
            bindings.any(|binding| qualified(binding.name) || binding.lexical.is_some_and(|lexical| qualified(lexical.of(model).name)))
        })
    }

    /// The class that a receiver names with the whole path of its package, or one that is nested in it. A receiver that is
    /// only this path is linked by the class.
    fn class_by_package_path(self, place: Place, receiver: &[Segment]) -> Option<Head> {
        let names: Vec<Text> = receiver.iter().take_while(|step| !step.call).map(|step| step.name).collect();
        if receiver.len() < 3 || names.len() == receiver.len() || names.len() < 2 {
            return None;
        }
        let owner = self.package_path_owner(place.file, &names)?;
        if let Some((point, taken)) = self.nested_class_point(owner.file, receiver, owner.k, place.consumer) {
            return Some((Some(point), taken));
        }
        let class = TypeRef { name: names[owner.k], file: owner.file };
        (owner.k + 1 == names.len()).then(|| (Some(value_of(class, place.consumer)), owner.k + 1))
    }

    /// The class that the prefix of a whole module leads to (`away.Club.open().train()`, `away.Club().train().kick()`,
    /// `away.Club.first.train()`). A path without a call has to go on through a member of the class.
    // port: src/core/symbol-linker.ts#classBehindPrefix@87e5a0ec2946
    fn class_behind_prefix(self, asked: Asked) -> Res<Option<Head>> {
        let Asked { place, receiver, depth, .. } = asked;
        let Place { file, consumer, .. } = place;
        let (run, [head, class, after, ..]) = (self.run, receiver) else { return Ok(None) };
        if head.call || !run.imports_of(file).iter().any(|import| import.is_namespace && run.specifiers(import).has(head.name)) {
            return Ok(None);
        }
        let Some(found) = self.module_qualified_type(&joined(self, &receiver[..2], "."), class.name, file)? else { return Ok(None) };
        if !receiver.iter().any(|step| step.call) {
            let members = self.class_info(found).map(|class| class.properties.of(run.model()));
            if !members.is_some_and(|members| members.iter().any(|member| Text::from(member.name) == after.name)) {
                return Ok(None);
            }
        }
        let constructs = depth > 0 && !class.call && after.call && self.is_constructor_call(Some(run.language_of(file)), after.name);
        Ok(Some((Some(value_of(found, consumer)), if constructs { 3 } else { 2 })))
    }

    /// The class that the head names, with a step on it: one of its own, or a call of a class that it nests.
    fn class_at_head(self, asked: Asked, taken: usize) -> Res<Option<Head>> {
        let Asked { place, receiver, depth, .. } = asked;
        let Place { file, consumer, .. } = place;
        let run = self.run;
        let (head, Some(after)) = (receiver[0], receiver.get(taken)) else { return Ok(None) };
        let project = project_of(run, file);
        let imported = self.imported_type_ref(head.name, file, project)?;
        let class_file = match imported {
            Some((_, class_file)) => class_file,
            None => self.type_file_for(head.name, file, project, head.name)?,
        };
        let Some(class_file) = class_file else { return Ok(None) };
        let written = run.texts.get(head.name);
        let mut name = imported.map_or_else(|| written.strip_prefix("::").map_or(head.name, |name| run.texts.keep(name)), |(name, _)| name);
        // Of two classes of the name in the caller's file, the one that its own function declares.
        let here = self.caches.calls.call_at.get().filter(|at| imported.is_none() && class_file == file && at.file == file);
        if let Some(at) = here.and_then(|at| self.twins(file).function_twin(run, at.line, head.name, false)) {
            name = class_key(run, &run.analysis(file).classes.of(run.model())[at as usize]);
        }
        let (mut point, mut taken) = (value_of(TypeRef { name, file: class_file }, consumer), taken);
        if imported.is_none() && !after.call && receiver[taken..].iter().any(|step| step.call) {
            if let Some(nested) = self.nested_class_point(class_file, receiver, 0, consumer) {
                (point, taken) = nested;
            }
        }
        // The call builds one of the class, so the steps go on from that.
        if let Some(call) = receiver.get(taken).filter(|step| depth > 0 && step.call) {
            if self.is_constructor_call(Some(run.language_of(file)), call.name) {
                taken += 1;
            }
        }
        Ok(Some((Some(point), taken)))
    }

    /// What a function gives that is called through the package or the module it is in (`squad.Pick()`). Asked once at a time: a
    /// local may be named after the package whose function gives it.
    fn package_call(self, place: Place, receiver: &[Segment], taken: usize) -> Res<Option<Head>> {
        let Place { file, symbol, consumer } = place;
        let (run, texts) = (self.run, &self.run.texts);
        let head = receiver[0];
        let Some(called) = receiver.get(taken).filter(|step| step.call) else { return Ok(None) };
        let name = texts.member(head.name, called.name);
        let Some(open) = self.caches.calls.open_call(PackageCall { file, symbol, name, in_chain: true }) else { return Ok(None) };
        let ends_in_head = |source: &str| source.rsplit(['.', '/', '\\', ':']).next() == Some(texts.get(head.name));
        if !run.imports_of(file).iter().any(|import| run.specifiers(import).has(head.name) || ends_in_head(run.text(import.source))) {
            return Ok(None);
        }
        let site = match self.call_in(file, symbol, name) {
            Some(call) => Site::new(file, symbol, call, false),
            None => Site::unwritten(file, symbol, name, 0),
        };
        let link = self.resolve_call_to_definition(site)?;
        drop(open);
        let Some(link) = link else { return Ok(None) };
        let calls = link.relation == SymbolLinkRelation::Calls;
        // A conversion to a type that is defined over another one gives a value of that type.
        if (calls || link.relation == SymbolLinkRelation::Instantiates) && self.is_defined_type(&link) {
            let class = TypeRef { name: link.target_symbol, file: link.target_file };
            return Ok(Some((Some(value_of(class, consumer)), taken + 1)));
        }
        if !calls {
            return Ok(None);
        }
        let point = self.declared_result_point(link.target_file, self.linked_def(&link)?, Receiver::none(consumer), false)?;
        Ok(Some((point, taken + 1)))
    }

    fn is_defined_type(self, link: &Link) -> bool {
        let class = self.class_info(TypeRef { name: link.target_symbol, file: link.target_file });
        class.is_some_and(|class| class.kind == Some(ClassInfoKind::Type))
    }

    /// The class that the names after `receiver[at]` lead to, each nested in the one before it, and how many steps that took.
    /// The longest path that the file has a class at.
    // port: src/core/symbol-linker.ts#nestedClassPoint@dbec93c72e6a
    fn nested_class_point(self, file: FileId, receiver: &[Segment], at: usize, consumer: Text) -> Option<(Point, usize)> {
        (at + 2..=end_of_names(self, receiver, at + 1)).rev().find_map(|taken| {
            let name = self.nested_class_by_path(file, &joined(self, &receiver[at..taken], "."))?;
            Some((value_of(TypeRef { name, file }, consumer), taken))
        })
    }
}
