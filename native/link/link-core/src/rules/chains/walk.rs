//! The steps of a receiver after its head, each read off the type that the one before it gives.

use crate::calls::{Receiver, Written};
use crate::classes::{plain_symbol, MemberSide};
use crate::contracts::class_type_parameters;
use crate::markers::has_marker;
use crate::visible::packages::project_of;
use crate::{Cx, Literals, Place, Point, Res, Segment, SymbolDef, TypeRef};
use js_regex::js_regex;
use link_api::{Text, ValueHop, ValueTaken};
use model::{said, says, trim, FileId, FunctionInfoLocalTypes, Id, Language, PropertyInfo};
use std::rc::Rc;

/// The step that a plugin writes where a value is one of a collection (`clubs.@element()`).
pub(super) const ELEMENT_STEP: &str = "@element";

/// The literals where the call that they are written on is the step.
// port: src/core/symbol-linker.ts#literalsFor@71b7121520d2
pub(super) fn literals_for(literals: Option<&Literals>, step: usize) -> Option<&Literals> {
    literals.filter(|literals| literals.step == Some(step))
}

/// Whether the local is given by one plain call and nothing says that it is another thing than what the call gives.
// port: src/core/symbol-linker.ts#isPlainCallInitializer@9a40ff2483ec
fn is_plain_call(cx: Cx, local: &FunctionInfoLocalTypes) -> bool {
    let model = cx.run.model();
    let marked = local.awaited == Some(true)
        || local.destructured(model).is_some()
        || local.member(model).is_some()
        || local.element(model).is_some()
        || local.iterator(model).is_some()
        || local.from_index.is_some()
        || local.choice(model).is_some()
        || local.inferred(model).is_some()
        || local.soft(model).is_some()
        || local.field(model).is_some()
        || local.alias_of(model).is_some()
        || local.key(model).is_some()
        || local.module(model).is_some();
    says(local.from) && !says(local.r#type) && !marked
}

/// The type argument that stands where a parameter of the class is written alone (`Item*`, `const Item&`). `None` for any
/// other spelling (`Item<int>`, `Item**`).
// port: src/core/symbol-linker.ts#boundParameter@25df9ffca04a
fn bound_parameter(written: &str, names: &[&str], args: &[Text]) -> Option<Text> {
    let twice = js_regex!(r"[&*]\s*[&*]").test(written);
    let bare = js_regex!(r"\b(?:const|volatile)\b", "g").replace(written, " ");
    let bare = js_regex!(r"\s*[&*]\s*", "g").replace(bare.as_str(), " ");
    let at = names.iter().position(|name| *name == trim(&bare)).filter(|_| !twice)?;
    args.get(at).copied()
}

impl<'m> Cx<'_, 'm> {
    /// What the step takes out of a declared type by its name, before a type is read.
    // port: src/core/symbol-linker.ts#valueOutOf@5945bb545c73
    pub(in crate::rules) fn value_taken(self, language: Language, step: &Segment) -> Res<Option<ValueTaken>> {
        let Some(out) = self.run.ask(language).value_out() else { return Ok(None) };
        let hop = ValueHop { name: self.run.texts.get(step.name), call: step.call, index: step.index };
        Ok(out.takes()?.and_then(|takes| takes(hop)))
    }

    /// The type that the step takes out of a type declared in the file, as it is written, and whether it is an element of it.
    pub(super) fn value_held(self, language: Language, declared: Written, step: &Segment) -> Res<Option<(Text, bool)>> {
        let texts = &self.run.texts;
        let Some(out) = self.run.ask(language).value_out() else { return Ok(None) };
        let hop = ValueHop { name: texts.get(step.name), call: step.call, index: step.index };
        let held = out.at()?.and_then(|at| at(texts.get(declared.text), hop)).filter(|held| !self.wrapper_shadowed(held.wrapper, declared.file));
        Ok(held.map(|held| (texts.keep(held.written), held.element)))
    }

    /// Whether the project declares a class by the name of a wrapper where the file could mean it: in a language of its family,
    /// and in its sub-project.
    // port: src/core/symbol-linker.ts#wrapperShadowed@7f9b072ab87a
    fn wrapper_shadowed(self, name: &str, declared_in: FileId) -> bool {
        let run = self.run;
        let Some(name) = run.texts.find(name) else { return false };
        let space = |file| {
            let language = run.language_of(file);
            // A language that states no family is one of its own, and never that of a language that states one.
            run.facts_for(language).and_then(|stated| stated.family).map_or(Err(language), |family| Ok(Text::from(family)))
        };
        let means = |file: FileId| space(file) == space(declared_in) && project_of(run, file) == project_of(run, declared_in);
        self.tables.class_files.of(name).iter().any(|file| means(*file))
    }

    // port: src/core/symbol-linker.ts#isElementHop@c0fc1b8080bb
    pub(super) fn is_element_step(self, step: &Segment) -> bool {
        step.call && self.run.texts.get(step.name) == ELEMENT_STEP
    }

    /// What the steps give, from a value whose type is known. The step of `literals` is counted in `rest`.
    // port: src/core/symbol-linker.ts#walkChain@0a1f5794f3fb
    pub(crate) fn walk_chain(
        self,
        start: Option<Point>,
        rest: &[Segment],
        awaited: bool,
        literals: Option<&Literals>,
        language: Option<Language>,
    ) -> Res<Option<Point>> {
        let (mut at, mut point) = (0, start);
        while let Some(step) = rest.get(at) {
            let Some((now, class)) = point.and_then(|point| Some((point, point.class()?))) else { return Ok(None) };
            let after = rest.get(at + 1);
            if let Some(after) = after {
                if self.is_element_step(after) {
                    point = self.element_step(now, class, step, after)?;
                    if point.is_none() {
                        return Ok(None);
                    }
                    at += 2;
                    continue;
                }
                if let Some(taken) = self.taken_out(now, class, step, after)? {
                    (point, at) = (Some(taken), at + 2);
                    continue;
                }
            }
            let last = at + 1 == rest.len();
            let bound = if now.written.and_then(Text::said).is_some() { self.type_argument_member(now, class, step, awaited && last)? } else { None };
            point = match bound {
                Some(bound) => Some(bound),
                None if step.call => self.method_result(now, step.name, awaited && last, None, literals_for(literals, at))?,
                None => self.member_read(now, class, step.name, language)?,
            };
            at += 1;
        }
        Ok(point)
    }

    /// What `after` takes out of the type that the step is declared with: a value of its wrapper or an element, or what the
    /// method states for a call on its result. `None` where `after` is a step like any other.
    fn taken_out(self, now: Point, class: TypeRef, step: &Segment, after: &Segment) -> Res<Option<Point>> {
        // Asked before the declared type, which is read for no step that takes nothing.
        if let Some(takes) = self.value_taken(self.run.language_of(class.file), after)? {
            if step.call && after.call && takes.wrapper {
                if let Some(held) = self.method_result(now, step.name, false, Some(after), None)? {
                    return Ok(Some(held));
                }
            }
            // A call after a call takes a value out of a wrapper, which was asked for, unless it takes an element.
            if !step.call || !after.call || takes.element {
                if let Some(declared) = self.type_of_member(class, step)? {
                    if let Some(held) = self.unwrapped(declared, after, now.consumer)? {
                        return Ok(Some(held));
                    }
                }
            }
        }
        if step.call && after.call && self.has_result_hops() {
            if let Some(hit) = self.instance_member(class, step.name, None)? {
                let def = self.definition_of(hit)?.copied();
                return self.result_hop_point(hit.file, def, after, now.consumer);
            }
        }
        Ok(None)
    }

    /// The type that the member of the class is declared with, or that it returns.
    fn type_of_member(self, class: TypeRef, step: &Segment) -> Res<Option<Written>> {
        if step.call {
            let declared = self.method_declared_return(class, step.name)?;
            return Ok(declared.map(|declared| Written { text: declared.written, file: declared.file }));
        }
        self.field_declared_type((class.name, Some(class.file)), step.name, true)
    }

    /// What a member that is read without a call is: a field, one of an embedded type, or a method that a read runs.
    fn member_read(self, now: Point, class: TypeRef, name: Text, language: Option<Language>) -> Res<Option<Point>> {
        let mut point = self.member_type(class, name);
        if point.is_none() {
            point = self.promoted_member_point(class, name)?;
        }
        if point.is_none() {
            point = self.reader_result(now, name)?;
        }
        if point.is_none() {
            point = self.getter_result(now, class, name)?;
        }
        if point.is_none() {
            point = self.bean_property_result(language, now, class, name)?;
        }
        if point.is_none() {
            point = self.nested_class_read(class, name, now.consumer)?;
        }
        Ok(point)
    }

    /// The type that the table has for the member of the class.
    pub(super) fn member_type(self, class: TypeRef, name: Text) -> Option<Point> {
        let key = self.name_key(self.run.language_of(class.file), name);
        self.member_type_at(class, key)
    }

    /// What the function states for the call `hop` on its result: a generator of a context gives what `with` binds.
    // port: src/core/symbol-linker.ts#resultHopPoint@90ced32407b3
    pub(super) fn result_hop_point(self, file: FileId, def: Option<SymbolDef>, hop: &Segment, consumer: Text) -> Res<Option<Point>> {
        let Some(def) = def.filter(|_| hop.call) else { return Ok(None) };
        let Some(own) = self.function_of_def(file, def)? else { return Ok(None) };
        let written = self.own_value(own.function.of(self.run.model()).result_hops(self.run.model()), hop.name);
        self.returned_point(written, file, Receiver::none(consumer), false, None)
    }

    /// Whether any function or method of the run states what a call on its result gives.
    // port: src/core/symbol-linker.ts#runHasResultHops@f9da1b2e8c9a
    pub(super) fn has_result_hops(self) -> bool {
        let model = self.run.model();
        *self.caches.rules.chains.has_result_hops.get_or_init(|| {
            self.run.files().iter().any(|file| {
                let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model));
                file.functions.of(model).iter().chain(methods).any(|function| function.result_hops(model).is_some())
            })
        })
    }

    /// The member of a value whose class is written with type arguments (`LazyRef<Club>`), where the class declares the member
    /// as one of its own type parameters: the argument there. `None` for everything else, which the other rules read.
    // port: src/core/symbol-linker.ts#typeArgumentMember@77b7c46bf247
    fn type_argument_member(self, now: Point, class: TypeRef, step: &Segment, awaited: bool) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let (Some(written), Some(written_in)) = (now.written, now.written_in) else { return Ok(None) };
        if step.ctor || step.index {
            return Ok(None);
        }
        let Some((_, args)) = self.parse_generic_type(run.texts.get(written))?.filter(|(_, args)| !args.is_empty()) else { return Ok(None) };
        let declared_name = self.declared_type_name(class.file, class.name)?;
        let name = plain_symbol(run.texts.get(declared_name));
        // A file may declare `LazyRef<Child>` and `LazyRef<Parent, Child>`.
        let classes = run.analysis(class.file).classes.of(model).iter();
        let mut taking = classes.filter(|own| run.texts.get(run.class_name(own)) == name && class_type_parameters(run, own).len() == args.len());
        let (Some(own), None) = (taking.next(), taking.next()) else { return Ok(None) };
        let step_name = run.texts.get(step.name);
        let declared = if step.call {
            let Some(hit) = self.instance_member(class, step.name, None)?.filter(|hit| hit.file == class.file) else { return Ok(None) };
            if plain_symbol(run.texts.get(hit.symbol)).strip_prefix(&*name).and_then(|rest| rest.strip_prefix('.')) != Some(step_name) {
                return Ok(None);
            }
            // Written inside this class, never the method of its twin.
            let inside = |def: &&SymbolDef| def.line >= own.line && (own.end_line == 0 || def.line <= own.end_line);
            let Some(def) = self.definition_of(hit)?.filter(inside) else { return Ok(None) };
            let rest = self.rest_of(*def);
            self.written_result(*def).filter(|_| rest.type_parameter_names.is_empty() && rest.generic.is_none())
        } else {
            let language = run.language_of(class.file);
            let key = self.name_key(language, step.name);
            let of_name = |property: &&PropertyInfo| self.name_key(language, property.name.into()) == key && says(property.r#type);
            own.properties.of(model).iter().find(of_name).and_then(|property| property.r#type).map(Text::from)
        };
        let Some(declared) = declared.map(|declared| run.texts.get(declared)) else { return Ok(None) };
        let names: Vec<&str> = class_type_parameters(run, own).of(model).iter().map(|name| run.text(*name)).collect();
        let bound = bound_parameter(declared.strip_suffix('?').unwrap_or(declared), &names, &args);
        let receiver = Receiver::of(class, now.consumer);
        self.returned_point(bound, written_in, receiver, awaited, None)
    }

    /// What `hop` takes out of a wrapper: the first type argument.
    // port: src/core/symbol-linker.ts#unwrappedDeclared@854a7f0bb5e0
    fn unwrapped(self, declared: Written, hop: &Segment, consumer: Text) -> Res<Option<Point>> {
        match self.value_held(self.run.language_of(declared.file), declared, hop)? {
            Some((held, _)) => self.returned_point(Some(held), declared.file, Receiver::none(consumer), false, None),
            None => Ok(None),
        }
    }

    /// The head of a chain that is declared as a wrapper or a collection (a local, a parameter or a field), with the step after
    /// it, which takes out what it holds. A name that several blocks declare decides nothing.
    // port: src/core/symbol-linker.ts#wrappedHead@12e8cc62b511
    pub(super) fn wrapped_head(self, place: Place, name: Text, hop: Option<&Segment>, via_self: bool) -> Res<Option<Point>> {
        let Place { file, symbol, consumer } = place;
        let (model, language) = (self.run.model(), self.run.language_of(file));
        let Some(hop) = hop.filter(|hop| !hop.ctor) else { return Ok(None) };
        if !self.is_element_step(hop) && self.value_taken(language, hop)?.is_none() {
            return Ok(None);
        }
        let key = self.name_key(language, name);
        let caller = if via_self { None } else { self.enclosing_callable(file, symbol)? };
        if let Some(caller) = caller {
            let mut locals = self.locals_in_sight(symbol, caller).filter(|local| self.name_key(language, local.name.into()) == key);
            if let Some(local) = locals.next() {
                if locals.next().is_some() || says(local.qualifier(model)) {
                    return Ok(None);
                }
                let declared = if says(local.from) {
                    self.wrapper_from_initializer(place, local)?
                } else {
                    said(local.r#type).map(Text::from).map(|text| Written { text, file })
                };
                return match declared {
                    Some(declared) => self.held_or_element(declared, hop, consumer),
                    None => Ok(None),
                };
            }
            let param = caller.of(model).params.of(model).iter().find(|param| self.name_key(language, param.name.into()) == key);
            if let Some(param) = param {
                let written = param.r#type.and_then(said).map(Text::from).filter(|_| !says(param.qualifier(model)));
                return match written {
                    Some(text) => self.held_or_element(Written { text, file }, hop, consumer),
                    None => Ok(None),
                };
            }
        }
        if !self.own_class(file, consumer) {
            return Ok(None);
        }
        match self.field_declared_type((consumer, Some(file)), name, true)? {
            Some(field) => self.held_or_element(field, hop, consumer),
            None => Ok(None),
        }
    }

    /// The type that the call writes which gives the local.
    // port: src/core/symbol-linker.ts#wrapperFromInitializer@34135d6dc1a0
    fn wrapper_from_initializer(self, place: Place, local: &FunctionInfoLocalTypes) -> Res<Option<Written>> {
        let language = self.run.language_of(place.file);
        let Some(from) = local.from.filter(|_| is_plain_call(self, local)) else { return Ok(None) };
        let Some(chain) = self.chain_of_value(from.into(), language)? else { return Ok(None) };
        // A head with the name of the local would type it by itself again.
        let by_itself = self.name_key(language, chain[0].name) == self.name_key(language, local.name.into());
        if by_itself || !chain[chain.len() - 1].call {
            return Ok(None);
        }
        let declared = self.chain_declared_type(place, &chain, 0)?;
        Ok(declared.map(|declared| Written { text: declared.written, file: declared.file }))
    }

    /// What `hop` takes out of the declared type: the value of a wrapper, or an element of a collection. The class that the hop
    /// names is the only one that the element may be.
    // port: src/core/symbol-linker.ts#heldOrElement@01c543544ced
    fn held_or_element(self, declared: Written, hop: &Segment, consumer: Text) -> Res<Option<Point>> {
        if !self.is_element_step(hop) {
            return self.unwrapped(declared, hop, consumer);
        }
        let point = self.element_point(declared, Receiver::none(consumer))?;
        let texts = &self.run.texts;
        let is_named = |point: &Point| {
            self.named_element(hop, declared.file).is_none_or(|named| named.is_some_and(|named| texts.get(named) == plain_symbol(texts.get(point.type_name))))
        };
        Ok(point.filter(is_named))
    }

    fn element_point(self, declared: Written, receiver: Receiver) -> Res<Option<Point>> {
        let element = self.declared_element_in(self.run.language_of(declared.file), declared.text, declared.file, None)?;
        match element {
            Some(element) => self.returned_point(Some(element.text), element.file, receiver, false, None),
            None => Ok(None),
        }
    }

    /// The class that the step of an element names, where it names one.
    fn named_element(self, hop: &Segment, file: FileId) -> Option<Option<Text>> {
        let named = hop.args.map(|args| trim(self.run.texts.get(args))).filter(|named| !named.is_empty())?;
        Some(self.receiver_type_name(Some(named), self.run.language_of(file), false))
    }

    /// An element of what the step before is declared as.
    // port: src/core/symbol-linker.ts#elementHop@fbd226fa589e
    fn element_step(self, now: Point, class: TypeRef, step: &Segment, hop: &Segment) -> Res<Option<Point>> {
        let Some(declared) = self.type_of_member(class, step)? else { return Ok(None) };
        let receiver = Receiver::of(class, now.consumer);
        let point = self.element_point(declared, receiver)?;
        Ok(point.filter(|point| self.named_element(hop, declared.file).is_none_or(|named| named == Some(point.type_name))))
    }

    /// The properties whose members are the class's own too.
    // port: src/core/symbol-linker.ts#embeddedPropsOf@905a0904afe7
    pub(crate) fn embedded_props_of(self, class: TypeRef) -> Res<Rc<[Id<PropertyInfo>]>> {
        let (run, model) = (self.run, self.run.model());
        Ok(self.caches.rules.chains.embedded_props.get_or(class, || {
            let properties = self.class_info(class).map(|class| class.properties.ids());
            properties.into_iter().flatten().filter(|property| has_marker(run, property.of(model), "embedded")).collect()
        }))
    }

    /// The member that the class has from a type that it embeds, at the nearest level that has it. `None` where two of one
    /// level differ.
    // port: src/core/symbol-linker.ts#promotedMemberPoint@14508ec12358
    fn promoted_member_point(self, class: TypeRef, name: Text) -> Res<Option<Point>> {
        let key = self.name_key(self.run.language_of(class.file), name);
        let declared = |at: TypeRef| Ok(crate::Told::or_unsaid(self.member_type_at(at, key)));
        Ok(self.nearest_embedded(class, name, &declared, &|hit: &Point| (hit.type_file, hit.type_name))?.known())
    }

    /// Whether a read of the member runs a method without parameters that is one of the class.
    // port: src/core/symbol-linker.ts#runsGetter@b6ae151e0d2c
    pub(crate) fn runs_getter(self, class: TypeRef, name: Text) -> Res<bool> {
        let Some(hit) = self.instance_member(class, name, None)? else { return Ok(false) };
        let model = self.run.model();
        Ok(self.routines_at(hit.file, hit.symbol).iter().any(|routine| routine.function.of(model).getter(model).is_some()))
    }

    // port: src/core/symbol-linker.ts#getterResult@4b6a8bd443d0
    fn getter_result(self, now: Point, class: TypeRef, name: Text) -> Res<Option<Point>> {
        if self.runs_getter(class, name)? {
            return self.method_result(now, name, false, None, None);
        }
        Ok(None)
    }

    /// The method that a read of the property runs (`getName()` for `name`), where the language has such.
    // port: src/core/symbol-linker.ts#beanGetterHit@edba1405d9de
    pub(crate) fn bean_getter_hit(self, language: Option<Language>, class: TypeRef, name: Text) -> Res<Option<Text>> {
        let Some(language) = language else { return Ok(None) };
        let Some(getters_of) = self.run.ask(language).bean_property_reads()? else { return Ok(None) };
        for getter in getters_of(self.run.texts.get(name)) {
            let getter = self.run.texts.keep(&getter);
            let Some(hit) = self.find_method_in_class(class.name, class.file, getter, None, MemberSide::Instance, false)? else { continue };
            let routines = self.routines_at(hit.file, hit.symbol);
            if routines.first().is_some_and(|routine| routine.function.of(self.run.model()).params.is_empty()) {
                return Ok(Some(getter));
            }
        }
        Ok(None)
    }

    // port: src/core/symbol-linker.ts#beanPropertyResult@dfa5a9593b6a
    fn bean_property_result(self, language: Option<Language>, now: Point, class: TypeRef, name: Text) -> Res<Option<Point>> {
        match self.bean_getter_hit(language, class, name)? {
            Some(getter) => self.method_result(now, getter, false, None, None),
            None => Ok(None),
        }
    }

    /// What the method gives that a member read calls, in a language where a call needs no parentheses.
    // port: src/core/symbol-linker.ts#readerResult@d070c369594b
    pub(super) fn reader_result(self, now: Point, name: Text) -> Res<Option<Point>> {
        match now.type_file {
            Some(file) if self.run.states(self.run.language_of(file), |facts| facts.parenless_member_reads) => self.method_result(now, name, false, None, None),
            _ => Ok(None),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::{function, list, with_run, Given};
    use link_api::Hooks;

    #[test]
    fn a_parameter_is_bound_where_it_is_written_alone() {
        with_run(Given::default(), |cx| {
            let args = [cx.name("Kit"), cx.name("Club")];
            let bound = |written: &str| bound_parameter(written, &["T", "U"], &args).map(|bound| cx.run.texts.get(bound));
            for alone in ["T", "T*", "T &", "const T&", "T volatile", " T "] {
                assert_eq!(bound(alone), Some("Kit"), "{alone}");
            }
            assert_eq!([bound("U"), bound("const U * ")], [Some("Club"), Some("Club")]);
            assert_eq!([bound("T**"), bound("T* &"), bound("T<int>"), bound("constT"), bound("V")], [None; 5]);
            assert_eq!(bound_parameter("U", &["T", "U"], &args[..1]), None, "no argument stands there");
        });
    }

    #[test]
    fn a_plain_call_says_nothing_beside_the_call() {
        let is_plain = |more: &str| {
            let local = format!(r#"{{"name":"kit","type":"","from":"makeKit()"{more}}}"#);
            let file = list("functions", &[function("play", [1, 9], &list("localTypes", &[local]))]);
            with_run(Given::of(&Hooks::NONE, "", &[("a.ts", &file)]), |cx| {
                let model = cx.run.model();
                is_plain_call(cx, &cx.run.files()[0].functions.of(model)[0].local_types.unwrap().of(model)[0])
            })
        };
        assert!(is_plain(""));
        for more in [
            r#""type":"Kit""#,
            r#""from":"""#,
            r#""awaited":true"#,
            r#""destructured":true"#,
            r#""member":true"#,
            r#""fromIndex":0"#,
            r#""inferred":true"#,
            r#""key":"home""#,
        ] {
            assert!(!is_plain(&format!(",{more}")), "{more}");
        }
        assert!(is_plain(r#","awaited":false"#));
    }
}
