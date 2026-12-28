//! What a generic handler calls on the value that its caller hands it.

use crate::calls::Receiver;
use crate::classes::MemberSide;
use crate::tables::{InterfaceEntry, InterfaceId, SymbolDef};
use crate::tail::{LinkId, Tail};
use crate::{Cx, Link, Res};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use link_shared::written::is_word;
use model::{trim, Confidence, FileId, FunctionInfo, Str, SymbolLinkStrategy};
use std::borrow::Cow;

/// A function by its file and its symbol.
type Place = (FileId, Text);

/// The interfaces by their name.
type Interfaces = NumberTable<Text, Option<InterfaceId>>;

/// A parameter whose type is an interface with implementations, and the members that the function calls on it.
struct Dispatch<'r> {
    param: Str,
    interface: &'r InterfaceEntry,
    methods: Vec<Text>,
}

/// Adds the links from who calls a generic handler to the methods of the one implementation that it hands over.
///
/// `create(match: IMatch)` calls `match.save()`, and who calls it hands a `Friendly`: the type stands at the call, not in the
/// handler. The call says it in a literal (`create(&league.Friendly{})`), else the types of the caller's parameters and locals
/// do, where they name exactly one implementation. A route whose handler is built for one type says it for all the handlers
/// that its own hands the value on to, three calls deep.
// port: src/core/symbol-linker.ts#parameterDispatchLinks@0e272cd38941
pub(in crate::tail) fn parameter_dispatch_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let (run, model) = (cx.run, cx.run.model());
    let by_name = interfaces_by_name(cx);
    if by_name.is_empty() {
        return Ok(());
    }
    let dispatches = dispatches_of(cx, &by_name)?;
    if dispatches.is_empty() {
        return Ok(());
    }
    let mut found = Found { cx, seen: NumberSet::default(), links: Vec::new() };
    let function_at = |file, symbol| cx.functions_by_symbol(file, symbol).next_back().map(|function| function.of(model));
    for (_, link) in tail.links.iter() {
        let Some(of_target) = dispatches.get((link.target_file, link.target_symbol)) else { continue };
        let Some(caller) = function_at(link.source_file, link.source_symbol) else { continue };
        let mentioned = types_of(cx, caller);
        // A literal that the call hands to the parameter names its type outright, whatever else the caller speaks of.
        let is_site = |call: &&model::CallInfo| call.line == link.source_line && Text::from(call.name) == link.call_name;
        let args = caller.calls.of(model).iter().filter(is_site).find_map(|call| call.args(model));
        let handler = args.and_then(|args| Some((args.of(model), function_at(link.target_file, link.target_symbol)?)));
        for dispatch in of_target {
            let arg = handler.and_then(|(args, handler)| {
                let index = handler.params.of(model).iter().position(|param| param.name == dispatch.param)?;
                args.get(index)
            });
            let literal = arg.and_then(|arg| js_regex!(r"^&?([\w.]+)\{").first_group(run.text(*arg)));
            let source = (link.source_file, link.source_symbol, link.source_line);
            found.dispatch(source, dispatch, literal.unwrap_or(&mentioned))?;
        }
    }

    let mut forward: Option<NumberMap<Place, Vec<LinkId>>> = None;
    for file in run.files() {
        for route in file.routes.of(model) {
            let Some(types) = route.handler_types(model).filter(|types| !types.is_empty()) else { continue };
            let forward = forward.get_or_insert_with(|| {
                let mut by_source: NumberMap<Place, Vec<LinkId>> = NumberMap::default();
                for (id, link) in tail.links.iter().filter(|(_, link)| !link.navigational) {
                    by_source.entry((link.source_file, link.source_symbol)).or_default().push(id);
                }
                by_source
            });
            let mentioned = types.of(model).iter().map(|name| run.text(*name)).collect::<Vec<_>>().join(" ");
            let symbol = cx.route_symbol_name(route);
            let mut visited: NumberSet<Place> = NumberSet::default();
            let mut frontier = vec![(file.file_path, symbol)];
            for _ in 0..3 {
                let mut next = Vec::new();
                for link in frontier.iter().filter_map(|place| forward.get(place)).flatten() {
                    let link = tail.links.get(*link);
                    let target = (link.target_file, link.target_symbol);
                    if !visited.insert(target) {
                        continue;
                    }
                    let Some(of_target) = dispatches.get(target) else {
                        next.push(target);
                        continue;
                    };
                    for dispatch in of_target {
                        found.dispatch((file.file_path, symbol, route.line), dispatch, &mentioned)?;
                    }
                }
                frontier = next;
            }
        }
    }
    for link in found.links {
        tail.links.add(link);
    }
    Ok(())
}

/// The interfaces that something implements, by their name: nothing for a name that several of them have.
fn interfaces_by_name(cx: Cx) -> Interfaces {
    let mut by_name = Interfaces::default();
    for (_, id) in cx.tables.interfaces.rows() {
        let interface = cx.tables.interfaces.at(*id);
        if !interface.impls.is_empty() {
            let is_first = !by_name.contains(interface.name);
            by_name.set(interface.name, is_first.then_some(*id));
        }
    }
    by_name
}

/// The dispatches of every function that has some. Of several functions of a symbol the last one with a dispatch counts.
fn dispatches_of<'r>(cx: Cx<'r, '_>, by_name: &Interfaces) -> Res<NumberTable<Place, Vec<Dispatch<'r>>>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut dispatches = NumberTable::default();
    for file in run.files() {
        let path = file.file_path;
        for function in file.functions.of(model) {
            let own = of_function(cx, path, function, by_name)?;
            if !own.is_empty() {
                dispatches.set((path, function.name.into()), own);
            }
        }
        for class in file.classes.of(model) {
            for method in class.methods.of(model) {
                let own = of_function(cx, path, method, by_name)?;
                if !own.is_empty() {
                    dispatches.set((path, run.texts.member(run.class_name(class), method.name)), own);
                }
            }
        }
    }
    Ok(dispatches)
}

fn of_function<'r>(cx: Cx<'r, '_>, file: FileId, function: &FunctionInfo, by_name: &Interfaces) -> Res<Vec<Dispatch<'r>>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut dispatches = Vec::new();
    for param in function.params.of(model) {
        let interface = interface_of(cx, file, function, param.r#type.map_or("", |written| run.text(written)), by_name)?;
        let Some(interface) = interface.filter(|interface| !interface.impls.is_empty()) else { continue };
        let name = run.text(param.name);
        let member = |call: &model::CallInfo| run.text(call.name).strip_prefix(name)?.strip_prefix('.').filter(|member| !member.contains('.'));
        let methods: Vec<Text> = function.calls.of(model).iter().filter_map(member).map(|member| run.texts.keep(member)).collect();
        if !methods.is_empty() {
            dispatches.push(Dispatch { param: param.name, interface, methods });
        }
    }
    Ok(dispatches)
}

/// The interface that the type of a parameter names: of two that only the number of their type parameters tells apart, the one
/// that is written, looked up from the file of the function.
fn interface_of<'r>(cx: Cx<'r, '_>, file: FileId, function: &FunctionInfo, written: &str, by_name: &Interfaces) -> Res<Option<&'r InterfaceEntry>> {
    let (texts, interfaces) = (&cx.run.texts, &cx.tables.interfaces);
    let bare = bare(written);
    let Some(name) = texts.find(&bare) else { return Ok(None) };
    if !written.is_empty() && cx.tables.arity_twins.has(name) {
        let own_class = if function.returns_own_class(cx.run.model()).is_some() { SymbolDef::RETURNS_OWN_CLASS } else { 0 };
        let by = SymbolDef::new(function.name.into(), function.line, own_class);
        let point = cx.returned_point(Some(texts.keep(written)), file, Receiver::none(Text::EMPTY), false, Some(by))?;
        let at = point.filter(|point| cx.plain(point.type_name) == name).and_then(|point| point.type_file);
        if let Some(twin) = at.and_then(|at| cx.arity_twin(file, Some(function.line), Some(written), at, name)) {
            return Ok(interfaces.of(twin.file, twin.name));
        }
    }
    Ok(by_name.get(name).copied().flatten().map(|id| interfaces.at(id)))
}

/// The last name of a written type, without the marks around it: `Match` of `*league.Match[]` and of `Match<Club>`.
fn bare(written: &str) -> String {
    let plain = js_regex!(r"^[*&\s]+|\[\]|<.*$", "gs").replace(written, "");
    trim(plain.rsplit(['.', ':', '\\']).next().unwrap_or("")).to_owned()
}

/// The types that the parameters and the locals of the function are written with.
fn types_of<'m>(cx: Cx<'_, 'm>, function: &FunctionInfo) -> Cow<'m, str> {
    let (run, model) = (cx.run, cx.run.model());
    let params = function.params.of(model).iter().map(|param| param.r#type.map_or("", |written| run.text(written)));
    let locals = function.local_types.unwrap_or_default().of(model).iter().map(|local| run.text(local.r#type));
    params.chain(locals).collect::<Vec<_>>().join(" ").into()
}

/// Whether the text names the class, with no letter beside it. The name is part of a pattern in the TypeScript, so one with a
/// sign of a pattern in it is read as one.
fn names_class(text: &str, class: &str) -> Res<bool> {
    if class.contains(|c: char| c.is_ascii_punctuation() && c != '_') {
        let Ok(pattern) = js_regex::dynamic(&format!(r"(?:^|[^\w]){class}(?![\w])"), "") else { outside!(1300) };
        return Ok(pattern.test(text));
    }
    Ok(text.match_indices(class).any(|(at, _)| !text[..at].ends_with(is_word) && !text[at + class.len()..].starts_with(is_word)))
}

/// The links that are found, each caller to each target once.
struct Found<'r, 'm> {
    cx: Cx<'r, 'm>,
    seen: NumberSet<(Place, Place)>,
    links: Vec<Link>,
}

impl Found<'_, '_> {
    /// The links of a caller to what the handler calls on the parameter, where the text names one implementation.
    fn dispatch(&mut self, source: (FileId, Text, u32), dispatch: &Dispatch, mentioned: &str) -> Res<()> {
        let (cx, texts) = (self.cx, &self.cx.run.texts);
        let mut only = None;
        for class in &dispatch.interface.impls {
            if names_class(mentioned, texts.get(class.class))? && only.replace(class).is_some() {
                return Ok(());
            }
        }
        let Some(class) = only else { return Ok(()) };
        let owner = cx.count_twin_key(class.class, class.twin_key);
        for method in &dispatch.methods {
            let Some(target) = cx.find_method_in_class(owner, class.file, *method, None, MemberSide::Instance, false)? else { continue };
            if !self.seen.insert(((source.0, source.1), (target.file, target.symbol))) {
                continue;
            }
            let call_name = texts.member(dispatch.param.into(), *method);
            let link = Link::between(source, call_name, crate::classes::Hit { symbol: cx.plain(target.symbol), ..target });
            self.links.push(Link { confidence: Some(Confidence::Inferred), ..link.by(SymbolLinkStrategy::InterfaceRedirect) });
        }
        Ok(())
    }
}
