//! What reaches a function through a value that is typed, watched, published or called by a contract.

pub mod contract_call;
pub mod event_bus;
pub mod job_event;
pub mod param_type;
pub mod prop_flow;
pub mod provide_inject_typed;
pub mod store_watch;
pub mod subject;
pub mod template_ref;
mod typed_values;

use crate::dispatch::targets::{spans_of, Span};
use link_api::{PerFile, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::is_identifier;
use model::{ClassInfo, Confidence, FileAnalysis, FileId, FunctionInfo, SymbolLinkRelation};
use std::convert::Infallible;
use std::rc::Rc;

/// The names of a call that is written as exactly so many of them, with a dot between two (`props.api.load`).
fn names<const N: usize>(call: &str) -> Option<[&str; N]> {
    let mut parts = call.split('.');
    let names = [(); N].map(|()| parts.next().unwrap_or(""));
    (parts.next().is_none() && names.iter().all(|name| is_identifier(name))).then_some(names)
}

/// A link that follows from the facts of both sides and that no text states.
fn inferred(source: Spot, call_name: Text, target: Spot) -> DispatchLink {
    DispatchLink { relation: Some(SymbolLinkRelation::Dispatch), ..DispatchLink::between(source, call_name, target, Confidence::Inferred) }
}

/// A function of a file, or a method with its class.
#[derive(Clone, Copy)]
struct Code<'m> {
    function: &'m FunctionInfo,
    class: Option<&'m ClassInfo>,
}

impl<'m> Code<'m> {
    /// The functions of the file, then the methods of its classes.
    fn all_of(run: &Run<'m>, file: &'m FileAnalysis) -> impl Iterator<Item = Code<'m>> + use<'m> {
        let model = run.model();
        let functions = file.functions.of(model).iter().map(|function| Code { function, class: None });
        let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model).iter().map(move |function| Code { function, class: Some(class) }));
        functions.chain(methods)
    }

    /// The first of the file under a symbol.
    fn named(run: &Run<'m>, file: &'m FileAnalysis, symbol: Text) -> Option<Code<'m>> {
        Code::all_of(run, file).find(|code| code.symbol(run) == symbol)
    }

    /// Its name, that of a method with the class before it (`ClubPage.save`).
    fn symbol(self, run: &Run) -> Text {
        match self.class {
            Some(class) => run.texts.member(run.class_name(class), self.function.name),
            None => self.function.name.into(),
        }
    }
}

/// The lines of the functions of a file, for all resolvers of these languages.
#[derive(Default)]
struct Spans(PerFile<Vec<Span>>);

impl Spans {
    fn of(cx: &DispatchCx) -> Rc<Spans> {
        let Ok(spans) = cx.seen.once(|| Ok::<_, Infallible>(Spans::default()));
        spans
    }

    fn in_file(&self, run: &Run, file: FileId) -> &[Span] {
        self.0.of(run, file, || spans_of(run, run.analysis(file)))
    }
}
