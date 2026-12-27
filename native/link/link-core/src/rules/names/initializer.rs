//! What a local is that a call, a member or an element of something makes.

use super::{MAX_INITIALIZER_DEPTH, MAX_RECEIVER_CHAIN};
use crate::basics::names::awaited_type;
use crate::calls::{Chain, Receiver, Written};
use crate::{Cx, Initializer, Place, Point, Res, Segment, TypeRef};
use link_api::{ElementUse, Run, Text, ValueHop};
use model::{said, trim, FunctionInfoLocalTypes, FunctionInfoLocalTypesIterator, Language};

impl Initializer {
    /// What the local states of the value that it is made from.
    pub(super) fn of_local(run: &Run, local: &FunctionInfoLocalTypes) -> Self {
        let model = run.model();
        let iterator = local.iterator(model).map(|iterator| match iterator {
            FunctionInfoLocalTypesIterator::Iterated => "iterated",
            FunctionInfoLocalTypesIterator::Dereferenced => "dereferenced",
        });
        Initializer {
            from: local.from.map(Text::from),
            awaited: local.awaited == Some(true),
            from_index: local.from_index,
            from_inner: local.from_inner(model).map(|inner| inner.of(model).iter().map(|at| *at as u32).collect()),
            element: local.element(model).is_some(),
            iterator: iterator.map(|iterator| run.texts.keep(iterator)),
            destructured: local.destructured(model).is_some(),
            member: local.member(model).is_some(),
            type_args: local.type_args(model).map(|args| args.of(model).iter().map(|arg| Text::from(*arg)).collect()),
            arg_types: local.arg_types(model).map(|args| args.of(model).iter().map(|arg| arg.map(Text::from)).collect()),
        }
    }

    /// The call states types for the type parameters of the function, or the types of its arguments.
    fn is_generic(&self) -> bool {
        self.type_args.is_some() || self.arg_types.is_some()
    }
}

impl<'m> Cx<'_, 'm> {
    /// What a local is that is made from a value (`from`): what the call is declared to give, the declared type of the member
    /// that is read, the element of the collection or of the tuple.
    // port: src/core/symbol-linker.ts#initializerPoint@2eaca4fc1970
    pub(crate) fn initializer_point(self, place: Place, local: &Initializer, depth: u32) -> Res<Option<Point>> {
        let Some(from) = local.from.filter(|from| *from != Text::EMPTY) else { return Ok(None) };
        if local.destructured || depth >= MAX_INITIALIZER_DEPTH {
            return Ok(None);
        }
        let of_whole = !local.member && local.from_index.is_none();
        if local.is_generic() && of_whole && !local.element {
            never!(self.may_be_generic(place, from)?, 20151);
        }
        if local.member {
            return self.awaited_member(place, from, local.awaited, depth);
        }
        if local.is_generic() && of_whole && local.element && local.iterator.is_none() {
            never!(self.may_be_generic(place, from)?, 20174);
        }
        if let Some(iterator) = local.iterator.filter(|_| local.from_index.is_some() || local.element) {
            return self.element_of_iterator(place, from, iterator, local.awaited, depth);
        }
        let Some(chain) = self.initializer_chain(place, from)? else { return Ok(None) };
        if local.from_index.is_some() || local.element {
            return self.element_of_value(place, local, &chain, depth);
        }
        // A call, or a member that is read off one (`useSquad(slug).explore`).
        if !chain.iter().any(|step| step.call) {
            return Ok(None);
        }
        match self.chain_point(place, &chain, depth + 1, local.awaited, None, None)? {
            Some(point) => Ok(Some(point)),
            None => self.path_function_result(place, from, local.awaited),
        }
    }

    /// The steps of the value, as the receiver of a call on it would have them. `None` where there are none or too many.
    fn initializer_chain(self, place: Place, from: Text) -> Res<Option<Chain>> {
        let called = self.run.texts.keep(&[self.run.texts.get(from), ".x"].concat());
        let chain = self.receiver_chain_of(called, Some(self.run.language_of(place.file)))?;
        Ok(chain.filter(|chain| (1..=MAX_RECEIVER_CHAIN + 1).contains(&chain.len())))
    }

    /// Whether `genericResult` could answer for the value: it is one call, by a bare name or through at most two names, and one
    /// of those is written in the function.
    fn may_be_generic(self, place: Place, from: Text) -> Res<bool> {
        let Some(chain) = self.initializer_chain(place, from)? else { return Ok(false) };
        let [names @ .., last] = &*chain else { return Ok(false) };
        if !last.call || names.len() > 2 || names.iter().any(|step| step.call || step.ctor) {
            return Ok(false);
        }
        if names.is_empty() {
            return Ok(true);
        }
        let (run, written) = (self.run, self.dotted_path(&chain)?);
        let caller = self.enclosing_callable(place.file, place.symbol)?;
        Ok(caller.is_some_and(|caller| caller.of(run.model()).calls.of(run.model()).iter().any(|call| Text::from(call.name) == written)))
    }

    /// The member that a pattern or a plain read takes off a value (`const { coach } = club`), by its declaration.
    fn awaited_member(self, place: Place, from: Text, awaited: bool, depth: u32) -> Res<Option<Point>> {
        let run = self.run;
        let Some(chain) = self.initializer_chain(place, from)?.filter(|chain| chain.len() >= 2) else { return Ok(None) };
        let (head, hop) = (chain[0], chain[chain.len() - 1]);
        // `var kit = options.Value`: the read takes the value out of the wrapper, as the same step of a chain does.
        if !hop.call && self.takes_out_of_wrapper(run.language_of(place.file), hop)? {
            return self.chain_point(place, &chain, depth + 1, false, None, None);
        }
        if let Some(declared) = self.chain_declared_type(place, &chain, depth)? {
            return self.returned_point(Some(declared.written), declared.file, nobody(place.consumer), awaited, declared.by);
        }
        // A member of a class that is written by its name (`val table = Table.T`): such a class heads no chain of declared types.
        if chain.len() == 2 && !head.call && !head.ctor && !self.tables.class_files.of(head.name).is_empty() {
            return self.chain_point(place, &chain, depth + 1, false, None, None);
        }
        Ok(None)
    }

    fn takes_out_of_wrapper(self, language: Language, hop: Segment) -> Res<bool> {
        let run = self.run;
        let Some(takes) = run.ask(language).value_out().map(|value_out| value_out.takes()).transpose()?.flatten() else { return Ok(false) };
        Ok(takes(ValueHop { name: run.texts.get(hop.name), call: hop.call, index: hop.index }).is_some_and(|taken| taken.wrapper))
    }

    /// What an iterator stands at (`clubs.begin()`): an element of what it is called on. Where that is no collection the call is
    /// one like any other.
    fn element_of_iterator(self, place: Place, from: Text, iterator: Text, awaited: bool, depth: u32) -> Res<Option<Point>> {
        let run = self.run;
        let chain = self.initializer_chain(place, from)?.filter(|chain| chain.len() >= 2);
        let held = match &chain {
            Some(chain) => self.chain_declared_type(place, &chain[..chain.len() - 1], depth)?,
            None => None,
        };
        if let Some(held) = held {
            let taken = if run.texts.get(iterator) == "dereferenced" { ElementUse::Dereferenced } else { ElementUse::Iterated };
            let element_of = run.ask(run.language_of(held.file)).collection_element_of()?;
            let element = element_of.and_then(|element_of| element_of(trim(run.texts.get(held.written)), Some(taken)));
            if let Some(element) = element.filter(|element| !element.is_empty()) {
                return self.returned_point(Some(run.texts.keep(&element)), held.file, nobody(place.consumer), false, None);
            }
        }
        self.initializer_point(place, &Initializer { from: Some(from), awaited, ..Initializer::default() }, depth + 1)
    }

    /// An element of the tuple that a call gives (`club, rank = cup.draw()`), or of the collection that is gone through, by the
    /// type that the call or the field is declared with.
    fn element_of_value(self, place: Place, local: &Initializer, chain: &[Segment], depth: u32) -> Res<Option<Point>> {
        let (run, model) = (self.run, self.run.model());
        let Some(declared) = self.chain_declared_type(place, chain, depth)? else { return Ok(None) };
        let language = run.language_of(declared.file);
        let stated = run.facts_for(language);
        let mut written = trim(run.texts.get(declared.written));
        if local.awaited {
            let later = stated.and_then(|facts| facts.async_result_types).unwrap_or_default();
            written = awaited_type(run, written, later.of(model));
        }
        let kept = run.texts.keep(written);
        let Some(index) = local.from_index else {
            let held = self.declared_element_in(language, kept, declared.file, None)?;
            return match held.filter(|held| held.text != Text::EMPTY) {
                Some(Written { text, file }) => self.returned_point(Some(text), file, nobody(place.consumer), false, None),
                None => Ok(None),
            };
        };
        // What the elements of a tuple type are is a rule of the language that nobody has written in Rust: the question stops
        // where the language has one, and the type is no tuple elsewhere.
        run.ask(language).tuple_elements_of()?;
        if !run.states(language, |stated| stated.binds_struct_fields) {
            return Ok(None);
        }
        // `auto [club, rank] = standing()` over a class of the project: its members in the order they are declared in.
        let holder = self.returned_point(Some(kept), declared.file, nobody(place.consumer), false, None)?;
        let Some((name, file)) = holder.and_then(|holder| Some((holder.type_name, holder.type_file?))) else { return Ok(None) };
        let Some(class) = self.class_info(TypeRef { name, file }).filter(|class| said(class.extends).is_none()) else { return Ok(None) };
        let mut members = class.properties.of(model).iter().filter(|property| !property.is_static);
        if members.clone().any(|member| said(member.r#type).is_none()) {
            return Ok(None);
        }
        let field = usize::try_from(index).ok().and_then(|index| members.nth(index)).and_then(|member| said(member.r#type));
        match field {
            Some(field) => self.returned_point(Some(field.into()), file, nobody(place.consumer), false, None),
            None => Ok(None),
        }
    }
}

/// The receiver of a function that is called on nothing that is known.
pub(super) fn nobody(consumer: Text) -> Receiver {
    Receiver { type_name: Text::EMPTY, type_file: None, consumer, class_side: false }
}
