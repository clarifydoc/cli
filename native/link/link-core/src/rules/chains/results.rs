//! What a call gives: the type that the definition is declared to return, else what its returns state.

use crate::basics::limits::{MAX_INITIALIZER_DEPTH, MAX_RESULT_DEPTH};
use crate::basics::names::awaited_type;
use crate::calls::{guards, Receiver, ResultOf, Written};
use crate::languages::same_family;
use crate::lookup::pick::path_to;
use crate::shape::{before, is_plain_name, SETUP};
use crate::tables::class_key;
use crate::visible::packages::project_of;
use crate::{CallAt, Cx, Literals, Place, Point, Res, Segment, SymbolDef, Told, TypeRef};
use link_api::Text;
use link_shared::written::is_capitalized;
use link_shared::{split_top_level, Split};
use model::{is_space, trim, ExportInfoKind, FileId, FunctionInfoReturnedMembersKind};

/// Whether the return type means the class that the function is called on.
fn is_self_type(written: &str) -> bool {
    matches!(written, "self" | "static" | "$this" | "this" | "Self")
}

/// What a function hands back, as its facts say it.
#[derive(Clone, Copy)]
enum Held {
    /// The text of a call or of a path.
    From(Text),
    /// The name of a local.
    Local(Text),
}

/// A value of the class, read by `consumer`.
pub(super) fn value_of(class: TypeRef, consumer: Text) -> Point {
    Point { container: Some(false), ..Point::of_type(class.name, Some(class.file), Text::EMPTY, consumer) }
}

/// Whether type arguments follow the last `name` of the type as written.
fn holds_types(written: &str, name: &str) -> bool {
    let from = written.rfind(name).map_or(name.len().saturating_sub(1), |at| at + name.len());
    written.get(from..).is_some_and(|rest| rest.trim_start_matches(is_space).starts_with('<'))
}

/// `/^(?:(?:this|self)\.)?[A-Za-z_$][\w$]*$/`
fn is_name_or_own_member(text: &str) -> bool {
    is_plain_name(text.strip_prefix("this.").or_else(|| text.strip_prefix("self.")).unwrap_or(text))
}

impl<'m> Cx<'_, 'm> {
    /// What a value of a written type is for who asks at the place: [`Cx::returned_point`] of no function and no receiver.
    pub(crate) fn point_of_written(self, place: Place, written: Written, awaited: bool) -> Res<Option<Point>> {
        self.returned_point(Some(written.text), written.file, Receiver::none(place.consumer), awaited, None)
    }

    /// What a function gives that is declared with the type. `by` is the function: its lines say which of two classes of one
    /// name in its file the type means. An awaited type loses the task or promise around it first.
    // port: src/core/symbol-linker.ts#returnedPoint@9da2766105f7
    pub(crate) fn returned_point(
        self,
        return_type: Option<Text>,
        declared_in: FileId,
        receiver: Receiver,
        awaited: bool,
        by: Option<SymbolDef>,
    ) -> Res<Option<Point>> {
        let (run, texts) = (self.run, &self.run.texts);
        let Some(return_type) = return_type.and_then(Text::said) else { return Ok(None) };
        let language = run.language_of(declared_in);
        let value = |class| value_of(class, receiver.consumer);
        let mut text = trim(texts.get(return_type));
        if awaited {
            let tasks = run.facts_for(language).and_then(|facts| facts.async_result_types).map_or(&[][..], |types| types.of(run.model()));
            let held = awaited_type(run, text, tasks);
            // A generator over another wrapper binds what that one holds.
            let binds_element = || run.states_of_calls(language, |calls| calls.generator_binds_element);
            if held == text && text.contains(['<', '[']) && binds_element() {
                let element = self.sole_type_argument(text).map(|element| texts.keep(element));
                return self.returned_point(element, declared_in, receiver, false, by);
            }
            text = held;
        }
        if is_self_type(text) {
            return Ok(receiver.class().map(value));
        }
        let Some(name) = self.receiver_type_name(Some(text), language, false).and_then(Text::said) else { return Ok(None) };
        let library = || Point { container: Some(false), library: true, ..Point::of_type(name, None, Text::EMPTY, receiver.consumer) };
        match by.map_or(Ok(Told::Unsaid), |by| self.returned_at_path(by, name, declared_in))? {
            Told::Is(at) => return Ok(Some(value(at))),
            Told::Nothing => return Ok(Some(library())),
            Told::Unsaid => {}
        }
        let line = by.map(|by| by.line);
        if let Some(by) = by.filter(|_| !text.contains(['.', ':'])) {
            if let Some(local) = self.twins(declared_in).function_twin(run, by.line, name, !by.has(SymbolDef::RETURNS_OWN_CLASS)) {
                let class = &run.analysis(declared_in).classes.of(run.model())[local as usize];
                return Ok(Some(value(TypeRef { name: class_key(run, class), file: declared_in })));
            }
        }
        // `returns(::Club)`: the class at that path or none, never another one of its last name.
        let project = project_of(run, declared_in);
        let scoped = self.scoped_type_name(Some(text), language).unwrap_or(name);
        if let Some(at) = self.constant_ref_at(scoped, declared_in, line)? {
            return Ok(Some(value(at)));
        }
        match self.lexical_path(texts.get(scoped), declared_in, project, &self.tables.class_at)? {
            Told::Is(at) => return Ok(Some(value(at))),
            Told::Nothing => return Ok(None),
            Told::Unsaid => {}
        }
        match self.path_type_ref(text, name, declared_in, line)? {
            Told::Is(file) => return Ok(Some(value(TypeRef { name, file }))),
            // A path into a library. With type arguments it may stand for what it holds.
            Told::Nothing => {
                let of_library = !holds_types(text, texts.get(name)) && self.has_hidden_namesake(name, declared_in)?;
                return Ok(of_library.then(library));
            }
            Told::Unsaid => {}
        }
        // `Club.Kit` where a nested class is a member of its owner: the one of that owner.
        let path = if self.nested_are_members(declared_in) { path_to(Some(text), texts.get(name)) } else { Vec::new() };
        if path.len() > 1 {
            if let Told::Is(nested) = self.class_by_path(&path.join("."), declared_in, None)? {
                return Ok(Some(value(nested)));
            }
        }
        let written = texts.keep(text);
        let (class, by_owner) = if let Some(class) = self.qualified_type_ref(written, name, declared_in)? {
            (class, false)
        } else if self.written_through_library_package(text, name, declared_in)? {
            return Ok(None);
        } else {
            // Nor does a path mean the class of its last name that the file has itself (`Club.House.Rules` beside its `Rules`).
            let spelled = path.len() > 1 || self.tables.class_at.has(declared_in, name) && !self.qualifier_fits(text, declared_in);
            let whole = if spelled { Told::Is(written) } else { Told::Unsaid };
            match self.type_ref_for(name, declared_in, project, None, whole)? {
                Some(found) => (found.class, found.by_owner),
                None => match self.held_namesake(name, text, declared_in)? {
                    Some(held) => (held, false),
                    None => return Ok(None),
                },
            }
        };
        if self.written_through_other_package(written, class) {
            return Ok(None);
        }
        Ok(Some(match self.arity_twin(declared_in, line, Some(text), class.file, class.name) {
            Some(twin) => value(twin),
            None => Point { by_owner, ..value(class) },
        }))
    }

    /// The class that a result is declared as through its namespace path: the one declaration at that path.
    /// [`Told::Nothing`] where the project has none, [`Told::Unsaid`] where several files declare it.
    // port: src/core/symbol-linker.ts#returnedAtPath@af3953c9d962
    fn returned_at_path(self, by: SymbolDef, name: Text, declared_in: FileId) -> Res<Told<TypeRef>> {
        let run = self.run;
        let evidence = run.facts_for(run.language_of(declared_in)).and_then(|stated| stated.class_names_by_evidence);
        let Some(separator) = evidence.map(|evidence| run.text(evidence.of(run.model()).separator)).filter(|separator| !separator.is_empty()) else {
            return Ok(Told::Unsaid);
        };
        // A definition that only one question knows (`SymbolDef::new`) says no more than its line.
        let path = Some(by).filter(|by| by.number != u32::MAX).and_then(|by| self.rest_of(by).return_path);
        let Some(path) = path.map(|path| run.texts.get(path)).filter(|path| before(path, separator, run.texts.get(name)).is_some()) else {
            return Ok(Told::Unsaid);
        };
        let candidates = self.nameable_class_files(name, declared_in)?;
        Ok(match self.files_by_type_path(declared_in, separator, path, &candidates, by.line)[..] {
            [] => Told::Nothing,
            [file] => Told::Is(TypeRef { name, file }),
            _ => Told::Unsaid,
        })
    }

    /// What a call of the definition is declared to give.
    // port: src/core/symbol-linker.ts#declaredResultPoint@87e71a6c1aca
    pub(crate) fn declared_result_point(self, file: FileId, def: Option<SymbolDef>, receiver: Receiver, awaited: bool) -> Res<Option<Point>> {
        self.returned_point(self.instance_return(def).known(), file, receiver, awaited, def)
    }

    /// What a call of the definition gives, as declared or else as its returns state it.
    // port: src/core/symbol-linker.ts#resultPoint@2d906570871b
    pub(super) fn result_point(self, file: FileId, def: Option<SymbolDef>, receiver: Receiver, awaited: bool) -> Res<Option<Point>> {
        match self.declared_result_point(file, def, receiver, awaited)? {
            Some(point) => Ok(Some(point)),
            None => self.stated_result_point(file, def, receiver, awaited),
        }
    }

    /// What a function gives that declares no type: the one class that all its returns are of. What an async function returns
    /// is that class only awaited.
    // port: src/core/symbol-linker.ts#statedResultPoint@6551483187be
    fn stated_result_point(self, file: FileId, def: Option<SymbolDef>, receiver: Receiver, awaited: bool) -> Res<Option<Point>> {
        let model = self.run.model();
        let Some(def) = def.filter(|def| self.written_result(*def).is_none()) else { return Ok(None) };
        let Some(at) = self.function_of_def(file, def) else { return Ok(None) };
        let function = at.function.of(model);
        if function.is_async && !awaited {
            return Ok(None);
        }
        let mut found: Option<Point> = None;
        for returned in function.returned_from(model).unwrap_or_default().of(model) {
            let returned = Text::from(*returned);
            let text = self.run.texts.get(returned);
            let point = if text == "this" {
                // A subclass that inherits a fluent method keeps its own type.
                match receiver.class() {
                    Some(class) => Some(Point { class_side: receiver.class_side, ..value_of(class, receiver.consumer) }),
                    None => self.own_class(file, at.owner).then(|| value_of(TypeRef { name: at.owner, file }, receiver.consumer)),
                }
            } else {
                let from = text.contains(['(', '.']);
                self.held_value_point(file, def, at.owner, if from { Held::From(returned) } else { Held::Local(returned) }, receiver.consumer)?
            };
            let Some(point) = point else { return Ok(None) };
            if found.is_some_and(|found| (found.type_file, found.type_name) != (point.type_file, point.type_name)) {
                return Ok(None);
            }
            found = Some(point);
        }
        Ok(found)
    }

    /// What a value is that a function hands back, read where the function stands.
    // port: src/core/symbol-linker.ts#heldValuePoint@b3b6d53f7be3
    fn held_value_point(self, file: FileId, def: SymbolDef, owner: Text, value: Held, consumer: Text) -> Res<Option<Point>> {
        let calls = &self.caches.calls;
        if calls.typing_results.borrow().len() >= MAX_RESULT_DEPTH {
            return Ok(None);
        }
        let Some(_open) = guards::open(&calls.typing_results, ResultOf { file, name: def.name, line: def.line }) else { return Ok(None) };
        // Of two classes of one name, the one that the lines of the function reach: the caller stands elsewhere.
        let here = CallAt { file, symbol: def.name, line: def.line, column: None };
        let _at = self.twins(file).names.is_some().then(|| guards::set(&calls.call_at, Some(here)));
        let place = Place { file, symbol: def.name, consumer: owner };
        let point = match value {
            Held::From(from) => {
                let Some(chain) = self.chain_of_value(from, self.run.language_of(file)) else { return Ok(None) };
                self.chain_point(place, &chain, 1, false, None, None)?
            }
            Held::Local(name) => self.scoped_name(place, name, 1, None)?,
        };
        Ok(point.and_then(|point| point.class()).map(|class| value_of(class, consumer)))
    }

    /// What the member of an object is that the definition returns. A function among them is none, and an object that takes
    /// in another one says nothing.
    // port: src/core/symbol-linker.ts#returnedMemberPoint@833918759c96
    pub(crate) fn returned_member_point(self, file: FileId, def: Option<SymbolDef>, key: Text, consumer: Text) -> Res<Option<Point>> {
        let model = self.run.model();
        let Some(def) = def else { return Ok(None) };
        let Some(at) = self.function_of_def(file, def) else { return Ok(None) };
        let function = at.function.of(model);
        let Some(members) = function.returned_members(model).filter(|_| function.returned_spreads(model).is_none_or(|spreads| spreads.is_empty())) else {
            return Ok(None);
        };
        let of_value = |kind| matches!(kind, FunctionInfoReturnedMembersKind::Value | FunctionInfoReturnedMembersKind::Outer);
        let Some(member) = members.of(model).iter().find(|member| member.key == key).filter(|member| of_value(member.kind)) else { return Ok(None) };
        let from = member.from.map(Text::from).and_then(Text::said).map(Held::From);
        let Some(value) = from.or_else(|| member.local.map(Text::from).and_then(Text::said).map(Held::Local)) else { return Ok(None) };
        self.held_value_point(file, def, at.owner, value, consumer)
    }

    /// What a call of the method on a value of the type gives. A method that returns its own class keeps the type of the
    /// value. With `unwrap`, what that call takes out of the wrapper that the method declares, and nothing else.
    // port: src/core/symbol-linker.ts#methodResult@78a82b9f8a47
    pub(super) fn method_result(self, point: Point, method: Text, awaited: bool, unwrap: Option<&Segment>, literals: Option<&Literals>) -> Res<Option<Point>> {
        let Some(type_file) = point.type_file else { return Ok(None) };
        let class = TypeRef { name: point.type_name, file: type_file };
        let mut hit = if point.class_side { self.called_member(class, method, true)? } else { None };
        if hit.is_none() {
            hit = self.called_member(class, method, false)?;
        }
        if hit.is_none() {
            hit = self.extension_method_for(type_file, class.name, Some(type_file), method, true)?;
        }
        let Some(hit) = hit else {
            if unwrap.is_some() {
                return Ok(None);
            }
            return match self.nested_class_read(class, method, point.consumer)? {
                Some(nested) => Ok(Some(nested)),
                None => self.framework_self_member(point, method),
            };
        };
        let def = self.called_def(hit, method)?;
        if let Some(unwrap) = unwrap {
            // A function that states no type declares no wrapper.
            let Some(text) = self.instance_return(def).known() else { return Ok(None) };
            let held = self.value_held(self.run.language_of(type_file), Written { text, file: hit.file }, unwrap)?;
            let Some((held, false)) = held else { return Ok(None) };
            return self.returned_point(Some(held), hit.file, point.into(), false, None);
        }
        // The overload that takes a class binds its type parameter to the literal of the call.
        if let Some((literals, def)) = literals.zip(def) {
            if let Some(bound) = self.result_by_literals(def, hit.file, literals)? {
                let typed = self.returned_point(Some(bound.text), bound.file, point.into(), awaited, None)?;
                if typed.is_some() {
                    return Ok(typed);
                }
            }
        }
        let next = self.result_point(hit.file, def, point.into(), awaited)?;
        // A class method that returns its own class gives the class itself, or a query of it.
        let of_class = def.is_some_and(|def| {
            let written = self.rest_of(def).return_type.flatten().map_or("", |written| trim(self.run.texts.get(written)));
            def.has(SymbolDef::CLASS_LEVEL) && !def.has(SymbolDef::RETURNS_INSTANCE) && is_self_type(written)
        });
        Ok(next.map(|next| Point { class_side: next.class_side || of_class, ..next }))
    }

    /// The class of the name that the class, or the nearest of its bases, nests, where one is a member of its owner.
    // port: src/core/symbol-linker.ts#nestedClassRead@52366a59efee
    pub(super) fn nested_class_read(self, class: TypeRef, name: Text, consumer: Text) -> Res<Option<Point>> {
        Ok(self.nested_class_member(class, name, false)?.map(|nested| value_of(nested, consumer)))
    }

    /// What the caller's own `name()` gives: a method of its class, or outside of any class a function of the file. The call
    /// that `caller` writes says which one, where the file has several.
    // port: src/core/symbol-linker.ts#ownMethodResult@8dba84893c38
    pub(super) fn own_method_result(
        self,
        (file, consumer): (FileId, Text),
        name: Text,
        awaited: bool,
        literals: Option<&Literals>,
        caller: Option<Text>,
    ) -> Res<Option<Point>> {
        if self.own_class(file, consumer) {
            let point = Point::of_type(consumer, Some(file), Text::EMPTY, consumer);
            return self.method_result(point, name, awaited, None, literals);
        }
        let linked = match caller {
            Some(caller) => self.linked_head_def(file, caller, name)?,
            None => None,
        };
        let Some(def) = self.or_in_file(linked, file, name) else { return Ok(None) };
        self.result_point(file, Some(def), Receiver { type_name: consumer, ..Receiver::none(consumer) }, awaited)
    }

    /// The definition, else the one that the file has under exactly this name.
    pub(super) fn or_in_file(self, linked: Option<SymbolDef>, file: FileId, name: Text) -> Option<SymbolDef> {
        linked.or_else(|| self.symbol_in(file, name).copied()).filter(|def| def.name == name)
    }

    /// A new value of the class that is written. A call without `new` (`bare_call`) builds one only where a class of exactly
    /// that name is declared.
    // port: src/core/symbol-linker.ts#instancePoint@0e30ebd46cff
    pub(crate) fn instance_point(self, written: Text, file: FileId, consumer: Text, bare_call: bool) -> Res<Option<Point>> {
        let run = self.run;
        let language = run.language_of(file);
        let name = if bare_call { Some(written) } else { self.scoped_type_name(Some(run.texts.get(written)), language) };
        let Some(name) = name.and_then(Text::said).filter(|name| !bare_call || is_capitalized(run.texts.get(*name))) else { return Ok(None) };
        // `new league.Table.Entry(1)`: the package before it says whose table it is.
        let whole = if self.written_through_owner(language, run.texts.get(name)) { Told::Is(written) } else { Told::Unsaid };
        let found = self.type_ref_for(name, file, project_of(run, file), None, whole)?;
        let found = found.filter(|found| !bare_call || self.tables.class_at.has(found.class.file, found.class.name));
        Ok(found.map(|found| Point { by_owner: found.by_owner, ..value_of(found.class, consumer) }))
    }

    /// A member that the program puts on every component, as the file reads it off `this`: what the file that installs it
    /// binds there. Two files that install the name decide nothing.
    // port: src/core/symbol-linker.ts#globalMember@d013271f5e78
    pub(super) fn global_member(self, file: FileId, name: Text) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let installed = self.caches.rules.chains.global_members.get_or_init(|| {
            let mut installed = link_api::NumberMap::<Text, Vec<_>>::default();
            for analysis in run.files() {
                for member in analysis.global_members(model).unwrap_or_default().ids() {
                    installed.entry(member.of(model).name.into()).or_default().push((analysis.file_path, member));
                }
            }
            installed
        });
        let Some(&[(installer, member)]) = installed.get(&name).map(Vec::as_slice) else { return Ok(None) };
        if !same_family(run, installer, file) {
            return Ok(None);
        }
        let binding = Text::from(member.of(model).binding);
        let import = run.imports_of(installer).iter().find(|import| run.specifiers(import).has(binding));
        let holder = match import {
            Some(import) => self.import_path(import.source.into(), installer)?,
            None => Some(installer),
        };
        let Some(holder) = holder else { return Ok(None) };
        let default = import.filter(|import| import.is_default).and_then(|_| {
            let exports = run.analysis(holder).exports.of(model);
            exports.iter().find(|export| export.kind == ExportInfoKind::Default)?.source_name.map(Text::from)
        });
        let place = Place { file: holder, symbol: run.texts.keep(SETUP), consumer: Text::EMPTY };
        self.scoped_name(place, default.unwrap_or(binding), 0, None)
    }

    /// What a function gives that returns the type of one of its parameters: the type of the argument, where that is a name.
    // port: src/core/symbol-linker.ts#passThroughResult@903714d2ed73
    pub(super) fn pass_through_result(self, place: Place, head: Segment, depth: u32) -> Res<Option<Point>> {
        let Some(args) = head.args else { return Ok(None) };
        let linked = self.linked_head_def(place.file, place.symbol, head.name)?;
        let own = self.or_in_file(linked, place.file, head.name).filter(|own| self.rest_of(*own).passes_through.is_some());
        let def = match own {
            Some(own) => Some(own),
            None => match self.imported_function_link(place.file, place.symbol, head.name)? {
                Some(link) => self.linked_def(&link)?,
                None => None,
            },
        };
        let Some((through, element)) = def.map(|def| (self.rest_of(def).passes_through, self.rest_of(def).passes_element)) else { return Ok(None) };
        let Some(at) = through.or(element) else { return Ok(None) };
        let args = split_top_level(self.run.texts.get(args), Split::default());
        let arg = args.get(at as usize).map_or("", |arg| trim(arg));
        if through.is_none() {
            // `first(clubs)`: an element of what the argument is declared as.
            if !is_name_or_own_member(arg) {
                return Ok(None);
            }
            let Some(declared) = self.argument_declared_type(place, arg)? else { return Ok(None) };
            let element = self.declared_element_in(self.run.language_of(place.file), declared.text, declared.file, None)?;
            let Some(element) = element else { return Ok(None) };
            return self.point_of_written(place, Written { text: element.text, file: declared.file }, false);
        }
        if !is_plain_name(arg) || depth >= MAX_INITIALIZER_DEPTH {
            return Ok(None);
        }
        self.scoped_name(place, self.run.texts.keep(arg), depth + 1, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn type_arguments_follow_the_last_name() {
        assert!(holds_types("cup.Later<Kit>", "Later") && holds_types("Later <Kit>", "Later"));
        assert!(!holds_types("cup.Later", "Later") && !holds_types("List<Later>", "Later"));
        assert!(!holds_types("Later", "Fans") && !holds_types("La", "Fans"), "the name is not there");
    }

    #[test]
    fn a_name_or_a_member_of_the_own_object() {
        assert!(["kit", "this.kit", "self.kit", "_kit$1"].into_iter().all(is_name_or_own_member));
        assert!(!["", "this.", "club.kit", "this.club.kit", "kit()", "1st"].into_iter().any(is_name_or_own_member));
    }
}
