//! MediatR: `_mediator.Send(new GetClubQuery(…))` runs the `Handle` of the class that implements
//! `IRequestHandler<GetClubQuery, …>`, and no call names it. The link goes from the function that sends to the handler of each
//! type that it makes, gets from a call or has as a parameter.

use super::classes::{each_class, ClassAt, Classes};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, Res, Run, Text};
use link_shared::dispatch::{DispatchCx, DispatchLink, Spot};
use link_shared::only;
use link_shared::services::bases_of;
use link_shared::written::{after_last, after_word, before_angles, before_last, is_word, split_type_args};
use model::{said, trim, ClassInfo, Confidence, FileId, FunctionInfo, Str};

/// What handles the requests of one type.
#[derive(Default)]
struct Handled {
    /// A request has one, the first that the files have; a notification has all of them.
    handlers: Vec<Spot>,
    is_notification: bool,
}

/// By the name of the type.
type Handlers = NumberMap<Text, Handled>;

/// The links of `mediatr`.
// port: src/extractors/plugins/csharp/dispatch.ts#CSharpMediatrResolver.resolve@62dc54cd516b
pub fn resolve(cx: &DispatchCx) -> Res<Vec<DispatchLink>> {
    let (run, model, classes) = (cx.run, cx.run.model(), Classes::of(cx)?);
    let mut handlers = Handlers::default();
    for (at, _) in each_class(cx) {
        let Some((request, is_notification)) = handled_type(cx, &classes, at) else { continue };
        let Some(handler) = handle_method(cx, &classes, at) else { continue };
        let handled = handlers.entry(run.texts.keep(&request)).or_default();
        handled.is_notification |= is_notification;
        if is_notification || handled.handlers.is_empty() {
            handled.handlers.push(handler);
        }
    }
    if handlers.is_empty() {
        return Ok(Vec::new());
    }
    let functions = || {
        cx.files().flat_map(|file| {
            let methods = file.classes.of(model).iter().flat_map(|class| class.methods.of(model).iter().map(move |method| (Some(class), method)));
            file.functions.of(model).iter().map(|function| (None, function)).chain(methods).map(move |(class, function)| (file.file_path, class, function))
        })
    };
    // The one type of a request that the functions of a name return (`Send(request.ToCreateCommand())`), nothing for several.
    let mut returned: NumberMap<Text, Option<Text>> = NumberMap::default();
    for (_, _, function) in functions() {
        let Some(request) = function.return_type.and_then(said).and_then(|written| request_of(run, run.text(written), &handlers)) else { continue };
        returned.entry(function.name.into()).and_modify(|other| *other = other.filter(|other| *other == request)).or_insert(Some(request));
    }
    let mut sent = Sent { run, handlers: &handlers, returned: &returned, links: Vec::new(), seen: NumberSet::default() };
    for (file, class, function) in functions() {
        let symbol = || class.map_or(function.name.into(), |class| run.texts.member(run.class_name(class), function.name));
        sent.collect(file, &symbol, function);
    }
    Ok(sent.links)
}

/// The type that a class handles and whether it is a notification: from an interface of its own, or from one that a generic
/// class above it has, with the type that the class gives it (`GetClubHandler : GetHandler<GetClubQuery>`).
// port: src/extractors/plugins/csharp/dispatch.ts#handledRequestType@72a56c77eab1
fn handled_type(cx: &DispatchCx, classes: &Classes, at: ClassAt) -> Option<(String, bool)> {
    let run = cx.run;
    let interface = js_regex!(r"\bI(Request|Notification|StreamRequest)Handler\s*<\s*([^,>]+)");
    let (mut current, mut given) = (at, Vec::new());
    for _ in 0..5 {
        let class = current.class(cx);
        if let Some(found) = bases_of(class, run).find_map(|base| interface.exec(base, 0)) {
            let written = trim(found.get(2).unwrap_or_default());
            let from_below = given_to(&given, written);
            // The interface still has a type parameter: a handler of no one type.
            if from_below.is_none() && has_type_parameter(run, class, written) {
                return None;
            }
            let request = bare_type(from_below.unwrap_or(written));
            return (!has_type_parameter(run, at.class(cx), request)).then(|| (request.to_string(), found.get(1) == Some("Notification")));
        }
        let (base, arguments) = base_class(cx, classes, current)?;
        let parameters = type_parameters(run, base.class(cx)).iter().map(|parameter| run.text(*parameter));
        given = parameters.zip(arguments).map(|(parameter, argument)| (parameter, given_to(&given, argument).unwrap_or(argument))).collect();
        current = base;
    }
    None
}

/// What a type parameter stands for. The last one counts where two have the same name.
fn given_to<'t>(given: &[(&'t str, &'t str)], parameter: &str) -> Option<&'t str> {
    given.iter().rfind(|(name, _)| *name == parameter).map(|(_, argument)| *argument)
}

fn type_parameters<'m>(run: &Run<'m>, class: &ClassInfo) -> &'m [Str] {
    class.type_parameters(run.model()).unwrap_or_default().of(run.model())
}

fn has_type_parameter(run: &Run, class: &ClassInfo, name: &str) -> bool {
    type_parameters(run, class).iter().any(|parameter| run.text(*parameter) == name)
}

/// The method that a handler runs: its own, else that of the nearest class above it.
// port: src/extractors/plugins/csharp/dispatch.ts#handleMethod@9fa61e72ae7d
fn handle_method(cx: &DispatchCx, classes: &Classes, at: ClassAt) -> Option<Spot> {
    let run = cx.run;
    let mut current = at;
    for _ in 0..5 {
        let class = current.class(cx);
        let is_handler = |method: &&FunctionInfo| matches!(run.text(method.name), "Handle" | "HandleAsync");
        if let Some(method) = class.methods.of(run.model()).iter().find(is_handler) {
            return Some(Spot { file: current.file, symbol: run.texts.member(run.class_name(class), method.name), line: method.line });
        }
        current = base_class(cx, classes, current)?.0;
    }
    None
}

/// The class that a class extends, where one alone has that name and takes as many type arguments, with these.
// port: src/extractors/plugins/csharp/dispatch.ts#baseClass@d37cbc2e9798
fn base_class<'m>(cx: &DispatchCx<'_, 'm>, classes: &Classes, at: ClassAt) -> Option<(ClassAt, Vec<&'m str>)> {
    let run = cx.run;
    let written = trim(run.text(at.class(cx).extends.and_then(said)?));
    let found = js_regex!(r"^([\w.]+)\s*(?:<(.*)>)?\s*$").exec(written, 0)?;
    let arguments = found.get(2).map_or(Vec::new(), split_type_args);
    let fits = |base: &&ClassAt| type_parameters(run, base.class(cx)).len() == arguments.len() && **base != at;
    let base = only(classes.written(cx, after_last(found.get(1)?, ".")).iter().filter(fits))?;
    Some((*base, arguments))
}

/// The links so far, and what they are made from.
struct Sent<'a, 'r, 'm> {
    run: &'r Run<'m>,
    handlers: &'a Handlers,
    returned: &'a NumberMap<Text, Option<Text>>,
    links: Vec<DispatchLink>,
    seen: NumberSet<(FileId, Text, FileId, Text)>,
}

impl Sent<'_, '_, '_> {
    // port: src/extractors/plugins/csharp/dispatch.ts#collectDispatch@612e05956774
    fn collect(&mut self, file: FileId, symbol: &dyn Fn() -> Text, function: &FunctionInfo) {
        let (run, handlers, returned) = (self.run, self.handlers, self.returned);
        let calls = function.calls.of(run.model());
        let made = || calls.iter().filter_map(|call| Some((call, request_of(run, made_type(run.text(call.name))?, handlers)?)));
        let or = |line: u32, other: u32| if line == 0 { other } else { line };
        let mut link = |line: u32, request: Text| self.link(Spot { file, symbol: symbol(), line }, request);
        // A notification is raised wherever it is made: a dispatcher that names no type publishes it later.
        for (call, request) in made().filter(|(_, request)| *request != Text::EMPTY && handlers.get(request).is_some_and(|handled| handled.is_notification)) {
            link(or(call.line, function.line), request);
        }
        let Some(line) = calls.iter().filter(|call| is_sending(run.text(call.name))).map(|call| call.line).find(|line| *line != 0) else { return };
        for (call, request) in made() {
            link(or(call.line, line), request);
        }
        for call in calls {
            let request = run.texts.find(after_last(run.text(call.name), ".")).and_then(|name| *returned.get(&name)?);
            request.into_iter().for_each(|request| link(or(call.line, line), request));
        }
        for written in function.params.of(run.model()).iter().filter_map(|param| param.r#type.and_then(said)) {
            let request = request_of(run, run.text(written), handlers);
            request.into_iter().for_each(|request| link(or(function.line, line), request));
        }
    }

    fn link(&mut self, source: Spot, request: Text) {
        let run = self.run;
        let Some(handled) = self.handlers.get(&request) else { return };
        let verb = if handled.is_notification { "Publish" } else { "Send" };
        for target in &handled.handlers {
            let is_itself = (target.file, target.symbol) == (source.file, source.symbol);
            if !is_itself && self.seen.insert((source.file, source.symbol, target.file, target.symbol)) {
                let call_name = run.texts.keep(&format!("{verb}({})", run.texts.get(request)));
                self.links.push(DispatchLink::between(source, call_name, *target, Confidence::Inferred));
            }
        }
    }
}

/// A sending call of a mediator: `_mediator.Send`, `Publish`, but not `socket.Send`.
fn is_sending(name: &str) -> bool {
    let receiver = before_last(name, ".");
    matches!(after_last(name, "."), "Send" | "SendAsync" | "Publish" | "PublishAsync")
        && (receiver.is_empty() || js_regex!("mediat|sender|publish|bus", "i").test(receiver))
}

/// `/^new\s+([A-Za-z_][\w.]*)/`: the type that a call makes a value of.
fn made_type(name: &str) -> Option<&str> {
    let made = after_word(name, "new")?;
    let made = &made[..made.find(|c| !is_word(c) && c != '.').unwrap_or(made.len())];
    made.starts_with(|first: char| first.is_ascii_alphabetic() || first == '_').then_some(made)
}

/// The type as written, where it is one that has a handler.
fn request_of(run: &Run, written: &str, handlers: &Handlers) -> Option<Text> {
    run.texts.find(bare_type(written)).filter(|request| handlers.contains_key(request))
}

/// A type without its arguments, its namespace, a `?` and an array's brackets.
// port: src/extractors/plugins/csharp/dispatch.ts#bareType@cbd0c906c1c2
fn bare_type(written: &str) -> &str {
    let value = trim(written).trim_end_matches('?');
    trim(after_last(before_angles(value.strip_suffix("[]").unwrap_or(value)), "."))
}
