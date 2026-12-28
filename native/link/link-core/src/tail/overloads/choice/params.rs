//! What the functions of this folder read of a parameter and of the language of a file.

use super::super::groups::keys::plain_param_type;
use super::super::{OverloadId, Param, Picking};
use link_api::{Asked, CallHooks, Text};
use model::{CallFacts, CallFactsHas, FileId};

impl<'m> Param<'m> {
    /// The type, where one is written.
    pub(super) fn typed(self) -> Option<Text> {
        self.written().and_then(Text::said)
    }

    /// `typeAsWritten`: the type with what its key leaves out. An empty one is told as it is.
    pub(super) fn as_written(self) -> Option<Text> {
        self.declared()?.type_as_written.map(Text::from)
    }

    /// `typeAsWritten ?? type`.
    pub(super) fn whole(self) -> Option<Text> {
        self.as_written().or_else(|| self.written())
    }
}

impl<'r, 'm> Picking<'_, 'r, 'm> {
    /// The hooks for the calls of the language of the file (`callsOf`).
    pub(super) fn hooks_of(&self, file: FileId) -> Option<Asked<'r, CallHooks>> {
        self.cx.run.ask(self.cx.run.language_of(file)).calls()
    }

    /// What the language of the file states of its calls (`callFactsOf`).
    pub(super) fn facts_of(&self, file: FileId) -> Option<&'m CallFacts> {
        self.cx.run.call_facts(self.cx.run.language_of(file))
    }

    /// Whether the language of the file has the hook (`callFactsOf(file)?.has`).
    pub(super) fn has_hook(&self, file: FileId, hook: CallFactsHas) -> bool {
        self.cx.run.gives_for_calls(self.cx.run.language_of(file), hook)
    }

    /// Whether the written type is a name that the signature of the overload leaves open.
    pub(super) fn is_open_type(&self, overload: OverloadId, written: Text) -> bool {
        let texts = &self.cx.run.texts;
        self.overload(overload).type_parameters.as_ref().is_some_and(|names| names.has_text(texts, plain_param_type(texts.get(written))))
    }

    /// The parameter at the place with its type, where it takes one argument of a type that is known: it is not variadic, and
    /// its type is none that the signature leaves open.
    pub(super) fn closed_param(&self, overload: OverloadId, at: usize) -> Option<(Param<'m>, Text)> {
        self.closed(overload, *self.overload(overload).params.get(at)?)
    }

    /// The same for a parameter that the caller has at hand.
    pub(super) fn closed(&self, overload: OverloadId, param: Param<'m>) -> Option<(Param<'m>, Text)> {
        let written = param.typed().filter(|written| !param.is_variadic(self.cx.run.model()) && !self.is_open_type(overload, *written))?;
        Some((param, written))
    }
}
