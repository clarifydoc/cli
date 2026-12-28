//! What a local is that a call, a member or an element of something makes.

use crate::basics::limits::MAX_INITIALIZER_DEPTH;
use crate::basics::names::awaited_type;
use crate::calls::{Receiver, Written};
use crate::{Cx, Initializer, Place, Point, Res, Segment, TypeRef};
use link_api::{ElementUse, Run, Text, TupleElements, TupleElementsOf};
use model::{said, trim, FunctionInfoLocalTypes, FunctionInfoLocalTypesIterator, Language};
use std::borrow::Cow;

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
            from_inner: local.from_inner(model).map(|inner| inner.of(model).iter().map(|at| at.cast_unsigned()).collect()),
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

/// The element of a tuple type at the end of the path, which has a place for each level that is nested. A negative place is
/// counted from the end.
// port: src/core/symbol-linker.ts#tupleElementAt@273a3b055ddb
fn tuple_element_at<'t>(elements_of: TupleElementsOf, written: &'t str, path: impl Iterator<Item = i32>) -> Option<Cow<'t, str>> {
    let mut element = Cow::Borrowed(written);
    for at in path {
        element = match element {
            Cow::Borrowed(written) => element_at(elements_of, written, at)?,
            Cow::Owned(written) => Cow::Owned(element_at(elements_of, &written, at)?.into_owned()),
        };
    }
    Some(element)
}

fn element_at(elements_of: TupleElementsOf, written: &str, at: i32) -> Option<Cow<'_, str>> {
    match elements_of(written)? {
        TupleElements::Each(each) => Some(Cow::Borrowed(each)),
        TupleElements::InOrder(mut elements) => {
            let at = if at < 0 { elements.len().checked_sub(at.unsigned_abs() as usize)? } else { at as usize };
            (at < elements.len()).then(|| elements.swap_remove(at))
        }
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
        let (type_args, arg_types) = (local.type_args.as_deref(), local.arg_types.as_deref());
        if local.is_generic() && of_whole && !local.element {
            let generic = self.generic_result_point(place, from, type_args, arg_types, local.awaited)?;
            if generic.is_some() {
                return Ok(generic);
            }
        }
        if local.member {
            return self.awaited_member(place, from, local.awaited, depth);
        }
        if local.is_generic() && of_whole && local.element && local.iterator.is_none() {
            // `for _, kit := range squad.Wrap(kit)`: an element of what the generic call gives.
            if let Some(result) = self.generic_result(place, from, type_args, arg_types)? {
                if let Some(held) = self.declared_element_in(self.run.language_of(place.file), result.text, result.file, None)? {
                    let point = self.returned_point(Some(held.text), held.file, Receiver::none(place.consumer), false, None)?;
                    if point.is_some() {
                        return Ok(point);
                    }
                }
            }
        }
        if let Some(iterator) = local.iterator.filter(|_| local.from_index.is_some() || local.element) {
            return self.element_of_iterator(place, from, iterator, local.awaited, depth);
        }
        let Some(chain) = self.chain_of_value(from, self.run.language_of(place.file))? else { return Ok(None) };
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

    /// The member that a pattern or a plain read takes off a value (`const { coach } = club`), by its declaration.
    fn awaited_member(self, place: Place, from: Text, awaited: bool, depth: u32) -> Res<Option<Point>> {
        let run = self.run;
        let Some(chain) = self.chain_of_value(from, self.run.language_of(place.file))?.filter(|chain| chain.len() >= 2) else { return Ok(None) };
        let (head, hop) = (chain[0], &chain[chain.len() - 1]);
        // `var kit = options.Value`: the read takes the value out of the wrapper, as the same step of a chain does.
        if !hop.call && self.takes_out_of_wrapper(run.language_of(place.file), hop)? {
            return self.chain_point(place, &chain, depth + 1, false, None, None);
        }
        if let Some(declared) = self.chain_declared_type(place, &chain, depth)? {
            return self.returned_point(Some(declared.written), declared.file, Receiver::none(place.consumer), awaited, declared.by);
        }
        // A member of a class that is written by its name (`val table = Table.T`): such a class heads no chain of declared types.
        if chain.len() == 2 && !head.call && !head.ctor && !self.tables.class_files.of(head.name).is_empty() {
            return self.chain_point(place, &chain, depth + 1, false, None, None);
        }
        Ok(None)
    }

    /// Whether the step takes the value out of a wrapper, as `.Value` does.
    fn takes_out_of_wrapper(self, language: Language, step: &Segment) -> Res<bool> {
        Ok(self.value_taken(language, step)?.is_some_and(|taken| taken.wrapper))
    }

    /// What an iterator stands at (`clubs.begin()`): an element of what it is called on. Where that is no collection the call is
    /// one like any other.
    fn element_of_iterator(self, place: Place, from: Text, iterator: Text, awaited: bool, depth: u32) -> Res<Option<Point>> {
        let run = self.run;
        let chain = self.chain_of_value(from, self.run.language_of(place.file))?.filter(|chain| chain.len() >= 2);
        let held = match &chain {
            Some(chain) => self.chain_declared_type(place, &chain[..chain.len() - 1], depth)?,
            None => None,
        };
        if let Some(held) = held {
            let taken = if run.texts.get(iterator) == "dereferenced" { ElementUse::Dereferenced } else { ElementUse::Iterated };
            let element_of = run.ask(run.language_of(held.file)).collection_element_of()?;
            let element = element_of.and_then(|element_of| element_of(trim(run.texts.get(held.written)), Some(taken)));
            if let Some(element) = element.filter(|element| !element.is_empty()) {
                return self.returned_point(Some(run.texts.keep(&element)), held.file, Receiver::none(place.consumer), false, None);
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
                Some(Written { text, file }) => self.returned_point(Some(text), file, Receiver::none(place.consumer), false, None),
                None => Ok(None),
            };
        };
        let elements_of = run.ask(language).tuple_elements_of()?;
        let inner = local.from_inner.as_deref().unwrap_or_default();
        let element =
            elements_of.and_then(|elements_of| tuple_element_at(elements_of, written, std::iter::once(index).chain(inner.iter().map(|at| at.cast_signed()))));
        if let Some(element) = element.filter(|element| !element.is_empty()) {
            return self.returned_point(Some(run.texts.keep(&element)), declared.file, Receiver::none(place.consumer), false, None);
        }
        if !run.states(language, |stated| stated.binds_struct_fields) {
            return Ok(None);
        }
        // `auto [club, rank] = standing()` over a class of the project: its members in the order they are declared in.
        let holder = self.returned_point(Some(kept), declared.file, Receiver::none(place.consumer), false, None)?;
        let Some((name, file)) = holder.and_then(|holder| Some((holder.type_name, holder.type_file?))) else { return Ok(None) };
        let Some(class) = self.class_info(TypeRef { name, file }).filter(|class| said(class.extends).is_none()) else { return Ok(None) };
        let mut members = class.properties.of(model).iter().filter(|property| !property.is_static);
        if members.clone().any(|member| said(member.r#type).is_none()) {
            return Ok(None);
        }
        let field = usize::try_from(index).ok().and_then(|index| members.nth(index)).and_then(|member| said(member.r#type));
        match field {
            Some(field) => self.returned_point(Some(field.into()), file, Receiver::none(place.consumer), false, None),
            None => Ok(None),
        }
    }
}
