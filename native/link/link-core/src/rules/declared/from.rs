//! What a receiver is that a binding around the call states (a parameter of a function literal, a name that an `if let` binds).

use crate::calls::{Receiver, Written};
use crate::shape::is_plain_name;
use crate::{Cx, Initializer, Place, Point, Res};
use link_api::Text;
use model::{trim, CallInfoReceiverFrom, CallInfoReceiverFromIterator};

/// What the binding is taken from, as the start of a chain.
fn initializer_of(cx: Cx, stated: &CallInfoReceiverFrom) -> Initializer {
    let (run, model) = (cx.run, cx.run.model());
    Initializer {
        from: Some(stated.from.into()),
        awaited: stated.awaited.is_some(),
        element: stated.element.is_some(),
        iterator: stated.iterator.map(|CallInfoReceiverFromIterator::Dereferenced| run.texts.keep("dereferenced")),
        member: stated.member.is_some(),
        arg_types: stated.arg_types.map(|types| types.of(model).iter().map(|written| written.map(Text::from)).collect()),
        ..Initializer::default()
    }
}

impl<'m> Cx<'_, 'm> {
    /// The value that a binding around the call states for its receiver: by the type that is written on it, by the function
    /// type of the parameter that a function literal is handed to, else by what the name or the call gives that it is taken
    /// from, or an element of that.
    ///
    /// A type that is written as a path has to reach the class that it is read as.
    // port: src/core/symbol-linker.ts#receiverFromPoint@b52c14f07e52
    pub(super) fn receiver_from_point(self, place: Place, stated: &CallInfoReceiverFrom) -> Res<Option<Point>> {
        let (run, language) = (self.run, self.run.language_of(place.file));
        let (from, element, awaited) = (Text::from(stated.from), stated.element.is_some(), stated.awaited.is_some());
        if let Some(handed) = stated.handed {
            return self.handed_parameter_point(place, Receiver::none(place.consumer), from, handed.of(run.model()), awaited);
        }
        if let Some(written) = stated.r#type.map(Text::from) {
            let held = if element { self.declared_element_in(language, written, place.file, None)? } else { Some(Written { text: written, file: place.file }) };
            let Some(held) = held else { return Ok(None) };
            let point = self.typed_as(place, held, !element && awaited)?;
            let class = point.as_ref().and_then(Point::class).filter(|_| !element && !awaited);
            let is_other = match class {
                Some(class) => !self.nearer_type_in_scope(place.file, run.texts.get(written), class)?,
                None => false,
            };
            return Ok(point.filter(|_| !is_other));
        }
        let name = run.texts.get(from);
        if is_plain_name(name) {
            let declared = self.argument_declared_type(place, name)?;
            if !element {
                return match declared {
                    Some(declared) => self.typed_as(place, declared, awaited),
                    None => self.scoped_name(place, from, 0, None),
                };
            }
            if let Some(declared) = declared {
                let written = run.texts.keep(trim(run.texts.get(declared.text)));
                if let Some(held) = self.declared_element_in(language, written, declared.file, None)? {
                    return self.typed_as(place, held, false);
                }
            }
        }
        let from_call = initializer_of(self, stated);
        if let Some(types) = from_call.arg_types.as_deref() {
            if let Some(point) = self.generic_head_chain_point(place, from, types, element)? {
                return Ok(Some(point));
            }
        }
        self.initializer_point(place, &from_call, 0)
    }

    /// A value of the type as written. In the file of the call its bare name means a class that is nested around the caller
    /// before any other one.
    fn typed_as(self, place: Place, written: Written, awaited: bool) -> Res<Option<Point>> {
        let Written { text, file } = written;
        if file == place.file && !awaited {
            let name = self.receiver_type_name(Some(self.run.texts.get(text)), self.run.language_of(file), false).and_then(Text::said);
            let nested = name.map_or(Ok(None), |name| self.nested_type_ref(place.consumer, name, file, false))?;
            if let Some(class) = nested.map(|nested| nested.class) {
                return Ok(Some(Point::of_type(class.name, Some(class.file), Text::EMPTY, place.consumer)));
            }
        }
        self.returned_point(Some(text), file, Receiver::none(place.consumer), awaited, None)
    }
}
