//! What a parameter or a member binds of a value: whether it may change it, and whether it takes one that is only there for the
//! call.

use super::super::groups::keys::plain_param_type;
use super::super::kinds::is_value_kind;
use super::super::{ArgumentKinds, CallSite, LinkId, OverloadId, Param, Picking};
use super::bound_value::{binding_rank, binds_better, BoundValue, Mark, Value};
use crate::basics::names::{before_last, is_deferred_kind, pointer_parts};
use crate::{Res, Told};
use js_regex::js_regex;
use link_api::{AliasHolds, ForwardedParameter, ParameterBindingOf, Text};
use model::{CallFactsHas, Language, Str};
use std::borrow::Cow;
use std::rc::Rc;

/// What an overload binds, place by place, the object first, and the types of its parameters under their references.
struct Bound<'r> {
    places: Vec<BoundValue>,
    alike: Vec<(bool, Cow<'r, str>)>,
}

/// The values of one call, for the overloads of one language.
struct Values<'s, 'p, 'r, 'm> {
    picking: &'s Picking<'p, 'r, 'm>,
    site: &'s CallSite<'m>,
    language: Language,
    binding_of: Option<ParameterBindingOf>,
    forwards: Option<ForwardedParameter>,
    /// What the call says of each argument as a value.
    marks: Option<&'m str>,
    /// Empty without the marks.
    kinds: Rc<ArgumentKinds>,
    raw: Rc<[Text]>,
    received: Option<(Text, Vec<Text>)>,
    /// What the member is called on. None for a function, and where nothing is known of it.
    object: Option<Value>,
    among: &'m [Str],
}

fn is_unbindable(bound: BoundValue) -> bool {
    binding_rank(bound) == Some(0)
}

/// The key of a class without its stars and its type arguments.
fn class_head(key: &str) -> &str {
    let element = pointer_parts(key).map_or(key, |(element, _)| element);
    element.split('<').next().unwrap_or(element)
}

impl<'r, 'm> Values<'_, '_, 'r, 'm> {
    fn text(&self, text: Text) -> &'r str {
        self.picking.cx.run.texts.get(text)
    }

    /// None where the values of the call refuse the overload.
    fn read(&self, overload: OverloadId) -> Res<Option<Bound<'r>>> {
        let (picking, run) = (self.picking, self.picking.cx.run);
        let own = picking.overload(overload);
        let object = BoundValue { value: self.object.filter(|_| !own.on_class), binding: own.object_binding };
        if !own.on_class && is_unbindable(object) {
            return Ok(None);
        }
        let mut read = Bound { places: vec![object], alike: Vec::with_capacity(own.params.len()) };
        for (at, param) in own.params.iter().enumerate() {
            let written = param.whole().map_or("", |written| self.text(written));
            let bound = self.binding_of.filter(|_| !param.is_variadic(run.model())).and_then(|binding_of| binding_of(written));
            let forwarded = param.typed().is_none() && self.forwards.is_some_and(|forwards| forwards(written).is_some_and(|name| !name.is_empty()));
            let of_class = own.class_parameters.filter(|_| param.typed().is_none()).zip(bound.as_ref());
            let of_class = of_class.and_then(|((names, _), bound)| names.iter().position(|name| run.text(*name) == bound.referent));
            let mut value = self.value(at)?;
            if bound.is_some() && value != Some(Value::Temporary) {
                value = self.as_bound(value, overload, *param, at, of_class)?;
            }
            // A parameter of a type of its own takes the argument as it is, whatever it is.
            if forwarded && of_class.is_none() {
                value = None;
            } else if let Some(bound) = &bound {
                if is_unbindable(BoundValue { value, binding: Some(bound.binding) }) {
                    return Ok(None);
                }
            }
            read.places.push(BoundValue { value, binding: bound.as_ref().map(|bound| bound.binding) });
            read.alike.push(bound.map_or((false, Cow::Borrowed(written)), |bound| (true, bound.referent)));
        }
        Ok(Some(read))
    }

    /// What the argument at the place is. What `*name` reaches through a field that another file declares is not stated.
    fn value(&self, at: usize) -> Res<Option<Value>> {
        let Some(marks) = self.marks else { return Ok(None) };
        let mark = marks.as_bytes().get(at).and_then(|mark| Mark::of(*mark));
        let raw = self.raw.get(at).map_or("", |raw| self.text(*raw));
        let found = js_regex!(r"^@(\*?)(\w+)$").exec(raw, 0);
        let (is_reached, name) = found.map_or((false, None), |found| (found.get(1) == Some("*"), found.get(2)));
        if is_reached && matches!(mark, Some(Mark::Elsewhere { .. })) {
            return Ok(None);
        }
        self.picking.settled_value(mark, name.map(|name| self.picking.cx.run.texts.keep(name)), self.site, false)
    }

    /// The value as a parameter that is a reference binds it. An argument of another type is converted, and what the conversion
    /// makes is a temporary.
    fn as_bound(&self, value: Option<Value>, overload: OverloadId, param: Param<'m>, at: usize, of_class: Option<usize>) -> Res<Option<Value>> {
        let (picking, cx, run) = (self.picking, self.picking.cx, self.picking.cx.run);
        let own = picking.overload(overload);
        let kind = self.kinds.kinds.get(at).map_or("?", |kind| self.text(*kind));
        let declared = match (of_class, own.class_parameters, &self.received) {
            (None, ..) => param.typed(),
            (Some(at), Some((names, owner)), Some((class, args))) if *class == owner && args.len() == names.len() => args[at].said(),
            _ => None,
        };
        let is_open = |written: Text| own.type_parameters.as_ref().is_some_and(|names| names.has_text(&run.texts, plain_param_type(self.text(written))));
        let key = match declared.filter(|written| !is_open(*written)) {
            Some(written) => picking.key_in(self.language, own.file, written, own.ranked, None)?.said(),
            None => None,
        };
        let Some(key) = key else { return Ok(None) };
        let spelled = self.text(key);
        if let Some(unknown) = kind.strip_prefix('~') {
            let is_alias_of = cx.dealias(run.texts.keep(unknown), self.site.file, None)? == key;
            let holds_it = is_alias_of && matches!(picking.aliased_as(unknown, self.site)?, Told::Is(alias) if alias.held != AliasHolds::Pointer);
            return Ok(value.filter(|_| holds_it));
        }
        if kind == "?" || is_deferred_kind(kind) {
            return Ok(None);
        }
        // A class template names itself bare (`Queue&` in `Queue<T>`), also for a variable that an alias of one of its types is
        // declared with.
        let is_instance = || {
            own.class_parameters.is_some_and(|(_, owner)| owner == key)
                && kind.ends_with('>')
                && kind.strip_prefix(spelled).is_some_and(|args| args.starts_with('<'))
        };
        let is_own = kind == spelled || cx.type_hierarchy()?.ancestors(run, kind).is_some_and(|above| above.names.contains(key)) || is_instance();
        if is_own {
            return Ok(value);
        }
        Ok((is_value_kind(run, kind, self.among) && is_value_kind(run, spelled, self.among)).then_some(Value::Temporary))
    }
}

impl<'m> Picking<'_, '_, 'm> {
    /// The overloads left once those are out that the object of the call or an argument cannot be bound to (`wash()` of an object
    /// that is only read, on a member that changes it; a named `Kit` for a `Kit&&`), and those that another one, alike but for
    /// what it binds, takes better (`begin()` beside `begin() const` on an object that may be changed). An argument is refused
    /// only where its type is that of the parameter. All of them where every one is refused (`boundBest`,
    /// symbol-linker.ts:3670). The list is not empty and all of it are the overloads of one file.
    pub(in crate::tail::overloads) fn bound_best(&self, fits: Vec<OverloadId>, site: &CallSite<'m>, link: LinkId) -> Res<Vec<OverloadId>> {
        let (run, model) = (self.cx.run, self.cx.run.model());
        let first = self.overload(fits[0]);
        let Some(language) = first.type_key.filter(|_| self.has_hook(first.file, CallFactsHas::ParameterBinding)) else { return Ok(fits) };
        let Some(calls) = self.hooks_of(first.file) else { outside!(3673) };
        let call = site.call.of(model);
        let marks = call.arg_values(model).map(|marks| run.text(marks)).filter(|marks| !marks.is_empty());
        let symbol = self.link(link).target_symbol;
        let on_member = !before_last(run.texts.get(symbol), ".").is_empty() && self.constructor_owner(symbol)?.is_none();
        let object = if on_member {
            let mark = call.object_value(model).and_then(|mark| Mark::of(*run.text(mark).as_bytes().first()?));
            let name = js_regex!(r"^(?:this\.)?(\w+)\.[^.]+$").exec(run.text(call.name), 0).and_then(|found| found.get(1));
            self.settled_value(mark, name.map(|name| run.texts.keep(name)), site, true)?
        } else {
            None
        };
        let values = Values {
            picking: self,
            site,
            language,
            binding_of: calls.parameter_binding()?,
            forwards: calls.forwarded_parameter()?,
            marks,
            kinds: if marks.is_some() { self.arguments_of(site, link, fits[0])? } else { Rc::default() },
            raw: site.arg_kinds(model).unwrap_or_default(),
            received: if marks.is_some() { self.receiver_arguments(site)? } else { None },
            object,
            among: first.ranked.among(run),
        };
        let mut readings = Vec::with_capacity(fits.len());
        for overload in &fits {
            if let Some(read) = values.read(*overload)? {
                readings.push((*overload, read));
            }
        }
        if readings.is_empty() {
            return Ok(fits);
        }
        // Of thousands alike (members of one name in as many classes) few bind differently: each way is compared once.
        let mut ways: Vec<(&Bound, Vec<&[BoundValue]>)> = Vec::new();
        for (_, read) in &readings {
            let own = match ways.iter().position(|(first, _)| first.alike == read.alike) {
                Some(own) => &mut ways[own],
                None => {
                    ways.push((read, Vec::new()));
                    ways.last_mut().expect("it was just added")
                }
            };
            if !own.1.contains(&&read.places[..]) {
                own.1.push(&read.places);
            }
        }
        let is_beaten =
            |read: &Bound| ways.iter().any(|(first, places)| first.alike == read.alike && places.iter().any(|other| binds_better(other, &read.places)));
        Ok(readings.iter().filter(|(_, read)| !is_beaten(read)).map(|(overload, _)| *overload).collect())
    }

    /// Whether a construction from one value of the class runs the copy that the language gives every class: none of its
    /// constructors takes a value of the class, or of a type that nobody states. `maybe`: also where the text of the call does not
    /// tell the class of the value (`copiesImplicitly`, symbol-linker.ts:3733). A list of none has nothing to say (a reference that
    /// every constructor misfits).
    pub(in crate::tail::overloads) fn copies_implicitly(&self, list: &[OverloadId], site: &CallSite<'m>, link: LinkId, maybe: bool) -> Res<bool> {
        let (cx, run, model) = (self.cx, self.cx.run, self.cx.run.model());
        let texts = &run.texts;
        let Some(first) = list.first().map(|first| self.overload(*first)) else { return Ok(false) };
        let own = self.link(link);
        // The link names the class itself, or its constructor.
        let symbol = texts.get(own.target_symbol);
        let on_class = self.constructors_of(own.target_file, own.target_symbol).is_some();
        let owner = if on_class { symbol } else { before_last(symbol, ".") };
        let copies = self.facts_of(first.file).is_some_and(|facts| facts.implicit_copies.is_some());
        let Some(language) = first.type_key.filter(|_| copies && !owner.is_empty() && site.arg_count(model) == Some(1)) else { return Ok(false) };
        if site.arg_kinds(model).is_none() {
            return Ok(false);
        }
        let head_of = |written: Text| Res::Ok(class_head(texts.get(self.groups.type_key(cx, language, written)?)));
        let class = head_of(texts.keep(owner))?;
        if !(maybe && cx.may_pass_own_class(site.call.of(model))) {
            let read = self.arguments_of(site, link, list[0])?;
            let Some(kind) = read.kinds.first().map(|kind| texts.get(*kind)) else { outside!(3741) };
            let args = kind.find('<').filter(|_| kind.ends_with('>'));
            if args.map_or(kind, |args| &kind[..args]) != class {
                return Ok(false);
            }
        }
        for overload in list {
            let own = self.overload(*overload);
            if own.min > 1 || own.max < 1 {
                continue;
            }
            let param = own.params.first();
            let may_take_it = match param.and_then(|param| param.typed()) {
                Some(written) => {
                    self.is_open_type(*overload, written) || class_head(texts.get(self.key_in(language, own.file, written, own.ranked, None)?)) == class
                }
                None => match param.and_then(|param| param.as_written()).filter(|written| texts.get(*written).contains('<')) {
                    Some(written) => head_of(written)? == class,
                    None => true,
                },
            };
            if may_take_it {
                return Ok(false);
            }
        }
        Ok(true)
    }
}
