//! What a composable calls through its parameters, where the calls of it say what they hand over.

use crate::basics::names::{head_of_name, is_name};
use crate::classes::Hit;
use crate::groups::{keep_last, Groups};
use crate::tail::{LinkId, Links, Tail};
use crate::{Cx, Link, Res, Site};
use js_regex::js_regex;
use link_api::{NumberMap, NumberSet, NumberTable, Text};
use model::{said, CallInfo, CallInfoKind, Confidence, FileId, FunctionInfo, Id, Num, ParamInfo, Str, SymbolLinkRelation, SymbolLinkStrategy};

/// The symbol of what a component file does outside its functions.
const SETUP: &str = "<setup>";
/// How often the functions of a composable are looked through for those that reach the one in question.
const ROUNDS: u32 = 6;

/// A call that is made on a parameter, of the function itself or of the one around it, and that means nothing yet.
#[derive(Clone, Copy)]
struct Candidate<'m> {
    file: FileId,
    function: Id<FunctionInfo>,
    owner: Id<FunctionInfo>,
    /// Which parameter of the owner.
    index: usize,
    call: &'m CallInfo,
    /// The parameter states a type, so only a call that hands an object literal says what it holds.
    typed: bool,
}

impl<'m> Candidate<'m> {
    fn owner_key(&self, cx: Cx<'_, 'm>) -> OwnerKey {
        (self.file, self.owner.of(cx.run.model()).name.into())
    }

    /// Whether the call is made in a function inside the owner of the parameter.
    fn is_nested(&self) -> bool {
        self.function != self.owner
    }
}

type OwnerKey = (FileId, Text);

/// A call of an owner. The number of the call says the function that makes it.
#[derive(Clone, Copy)]
struct CallOf {
    file: FileId,
    symbol: Text,
    call: Id<CallInfo>,
}

impl CallOf {
    fn arg<'m>(self, cx: Cx<'_, 'm>, index: usize) -> Option<&'m str> {
        let model = cx.run.model();
        let args = self.call.of(model).args(model)?.of(model);
        args.get(index).and_then(|arg| said(*arg)).map(|arg| cx.run.text(arg))
    }
}

type CallsOf = NumberTable<OwnerKey, Vec<CallOf>>;

/// What a link says it goes from and to: a link is made once.
type Made = (FileId, Text, u32, Text, FileId, Text);

/// Adds the links to the functions that the calls of a function hand to the parameters it calls.
///
/// `useDialog(items, onSave)` runs `onSave(items)`, and the screen wrote what that is (`useDialog([], x => save(x))`). The
/// parameter has no type of its own, so the call meant nothing; what a caller hands over is what it STATES. Every call of the
/// owner has to state one and the same target, or nothing is linked. A default names one more that a caller can pick. The link
/// leaves the function that makes the call. Where the callers do not agree, each of them runs its own argument: see
/// [`Handed::instance_links`].
// port: src/core/symbol-linker.ts#handedParameterLinks@22c4bb540e85
pub(in crate::tail) fn handed_parameter_links(tail: &mut Tail) -> Res<()> {
    let cx = tail.cx;
    let model = cx.run.model();
    let wanted = candidates(cx, &tail.links);
    if wanted.is_empty() {
        return Ok(());
    }
    let mut handed = Handed {
        cx,
        links: &tail.links,
        calls: calls_of_owners(cx, &tail.links, &wanted),
        lists: CallLinks::of(&tail.links),
        seen: NumberSet::default(),
        found: Vec::new(),
    };
    for one in &wanted {
        let name = cx.run.text(one.call.name);
        let rest = name.split_once('.').map_or("", |(_, rest)| rest);
        let default = default_of(cx, &one.owner.of(model).params.of(model)[one.index]);
        let targets = handed.common_targets(one, rest, default)?;
        let source = (one.file, one.function.of(model).name.into(), one.call.line);
        match targets {
            Some(targets) => targets.into_iter().for_each(|target| handed.add(source, one.call.name.into(), target)),
            None if one.is_nested() => handed.instance_links(one, rest, default)?,
            None => {}
        }
    }
    for link in handed.found {
        tail.links.add(link);
    }
    Ok(())
}

/// The calls on parameters that mean nothing yet.
fn candidates<'m>(cx: Cx<'_, 'm>, links: &Links) -> Vec<Candidate<'m>> {
    let (run, model) = (cx.run, cx.run.model());
    let mut resolved: NumberSet<(FileId, Text, u32, Text)> = NumberSet::default();
    for (_, link) in links.iter().filter(|(_, link)| link.relation != SymbolLinkRelation::Reference) {
        resolved.insert((link.source_file, link.source_symbol, link.source_line, link.call_name));
    }
    let mut wanted = Vec::new();
    for file in run.files() {
        let path = file.file_path;
        let named = |function: Id<FunctionInfo>| run.text(function.of(model).name) != SETUP;
        // The functions with a parameter of the name, each once.
        let mut holders: Option<Groups<Id<FunctionInfo>>> = None;
        for function in file.functions.ids().filter(|function| named(*function)) {
            let of = function.of(model);
            for call in of.calls.of(model).iter().filter(|call| call.kind == CallInfoKind::Internal) {
                if resolved.contains(&(path, of.name.into(), call.line, call.name.into())) {
                    continue;
                }
                let name = run.text(call.name);
                let head = head_of_name(name);
                if !is_name(head) || head == "this" {
                    continue;
                }
                let holders = holders.get_or_insert_with(|| {
                    let params = |function: Id<FunctionInfo>| function.of(model).params.of(model);
                    let first = |params: &[ParamInfo], at: usize| params[..at].iter().all(|before| before.name != params[at].name);
                    let of_one = |function| {
                        (0..params(function).len()).filter(move |at| first(params(function), *at)).map(move |at| (params(function)[at].name.into(), function))
                    };
                    Groups::new(file.functions.ids().filter(|function| named(*function)).flat_map(of_one).collect())
                });
                // The function itself, or the one around it that has the parameter. Its own parameter hides those outside.
                let Some(head_text) = run.texts.find(head) else { continue };
                let index_in = |function: Id<FunctionInfo>| function.of(model).params.of(model).iter().position(|param| Text::from(param.name) == head_text);
                let around = |outer: &Id<FunctionInfo>| *outer != function && outer.of(model).line <= of.line && outer.of(model).end_line >= of.end_line;
                let mut owners = holders.of(head_text).filter(around);
                let owner = match (index_in(function), owners.next(), owners.next()) {
                    (Some(_), ..) => function,
                    (None, Some(only), None) => only,
                    _ => continue,
                };
                let Some(index) = index_in(owner) else { continue };
                let param = &owner.of(model).params.of(model)[index];
                let typed = said(param.r#type).is_some_and(|written| cx.receiver_type_name(Some(run.text(written)), file.language, false).is_some());
                if param.variadic(model) == Some(true) || (typed && name.len() <= head.len() + 1) {
                    continue;
                }
                wanted.push(Candidate { file: path, function, owner, index, call, typed });
            }
        }
    }
    wanted
}

/// The calls of each owner, as they are written. A link knows its call by the name and the line in the first function of its
/// source's name.
fn calls_of_owners<'m>(cx: Cx<'_, 'm>, links: &Links, wanted: &[Candidate<'m>]) -> CallsOf {
    let model = cx.run.model();
    let mut calls = CallsOf::default();
    wanted.iter().for_each(|one| {
        calls.set(one.owner_key(cx), Vec::new());
    });
    let mut known: NumberSet<(OwnerKey, Id<CallInfo>)> = NumberSet::default();
    for link in links.iter().map(|(_, link)| link).filter(|link| is_call(link)) {
        let owner = (link.target_file, link.target_symbol);
        let Some(of_owner) = calls.get_mut(owner) else { continue };
        let Some(function) = cx.functions_named(link.source_file, link.source_symbol).next() else { continue };
        let is_site = |call: &Id<CallInfo>| call.of(model).line == link.source_line && Text::from(call.of(model).name) == link.call_name;
        let Some(call) = function.of(model).calls.ids().find(is_site) else { continue };
        if known.insert((owner, call)) {
            of_owner.push(CallOf { file: link.source_file, symbol: link.source_symbol, call });
        }
    }
    calls
}

/// Whether the link is one of a call, which neither a reference nor a decorator is.
fn is_call(link: &Link) -> bool {
    !matches!(link.relation, SymbolLinkRelation::Reference | SymbolLinkRelation::Decorates) && !link.navigational
}

/// What stands for a parameter that a call leaves out, where it is a name (`onDone = close`) or a callback that makes one call
/// (`fetcher = (p) => Api.get(p)`).
fn default_of<'m>(cx: Cx<'_, 'm>, param: &ParamInfo) -> Option<&'m str> {
    let named = param.default_value.map(|value| cx.run.text(value)).filter(|value| is_name(value));
    named.or_else(|| param.default_callback(cx.run.model()).map(|callback| cx.run.text(callback)))
}

/// The links of calls, by the file they stay in and by the file they lead to, in their order.
#[derive(Default)]
struct CallLinks {
    within: NumberMap<FileId, Vec<LinkId>>,
    into: NumberMap<FileId, Vec<LinkId>>,
}

impl CallLinks {
    fn of(links: &Links) -> Self {
        let mut lists = CallLinks::default();
        for (id, link) in links.iter().filter(|(_, link)| is_call(link)) {
            if link.source_file == link.target_file {
                lists.within.entry(link.source_file).or_default().push(id);
            }
            lists.into.entry(link.target_file).or_default().push(id);
        }
        lists
    }
}

struct Handed<'t, 'r, 'm> {
    cx: Cx<'r, 'm>,
    links: &'t Links,
    calls: CallsOf,
    lists: CallLinks,
    seen: NumberSet<Made>,
    found: Vec<Link>,
}

impl<'m> Handed<'_, '_, 'm> {
    /// What the parameter is, whoever calls the owner: what all the calls state, and the default beside them. `None` where one
    /// of them states nothing, or where they do not agree.
    fn common_targets(&self, one: &Candidate<'m>, rest: &str, default: Option<&str>) -> Res<Option<Vec<Hit>>> {
        let cx = self.cx;
        let all = self.calls_of(one);
        // A test that calls the composable with a double says nothing of the screens: next to a call of production code only
        // those count. A function that only tests call keeps what they say.
        let of_production: Vec<CallOf> = all.iter().copied().filter(|call| !cx.is_test_file(call.file)).collect();
        let calls = if !of_production.is_empty() && !cx.is_test_file(one.file) { &of_production[..] } else { all };
        let default = default.filter(|default| !default.is_empty());
        let mut complete = !calls.is_empty();
        let mut stated: Vec<(FileId, Text, &str)> = Vec::with_capacity(calls.len() + 1);
        for call in calls {
            match call.arg(cx, one.index).filter(|arg| !one.typed || arg.starts_with('{')) {
                Some(arg) => stated.push((call.file, call.symbol, arg)),
                None => complete = false,
            }
        }
        if let Some(default) = default {
            stated.push((one.file, cx.run.texts.keep(SETUP), default));
        }
        // Without a default each call has to state it, with one those that do and the default.
        if stated.is_empty() || (default.is_none() && !complete) {
            return Ok(None);
        }
        let mut targets: Vec<Hit> = Vec::new();
        let mut all_found = true;
        for (file, symbol, text) in stated {
            match cx.stated_target(file, symbol, text, rest, one.call.line)? {
                Some(target) => keep_last(&mut targets, target, |target| (target.file, target.symbol)),
                None => all_found = false,
            }
        }
        // With a default the calls and it may disagree. Where a nested function runs the parameter, what each caller hands
        // over says more than all of them at once.
        let agree = targets.len() <= 1 || (default.is_some() && !one.is_nested());
        Ok((all_found && agree).then_some(targets))
    }

    fn calls_of(&self, one: &Candidate<'m>) -> &[CallOf] {
        self.calls.get(one.owner_key(self.cx)).map_or(&[], Vec::as_slice)
    }

    /// The calls hand over different things (`useSort(a, onA)` on one screen, `useSort(b, onB)` on another), and a function
    /// inside the composable runs them: who calls that function, or one that reaches it, runs what its own file hands over. The
    /// file has to call the composable once.
    fn instance_links(&mut self, one: &Candidate<'m>, rest: &str, default: Option<&str>) -> Res<()> {
        let (cx, links) = (self.cx, self.links);
        let model = cx.run.model();
        let owner = one.owner.of(model);
        let is_inside = |function: Id<FunctionInfo>| {
            let of = function.of(model);
            function != one.owner && cx.run.text(of.name) != SETUP && of.line >= owner.line && of.end_line <= owner.end_line
        };
        let mut runs: NumberSet<Text> = NumberSet::default();
        runs.insert(one.function.of(model).name.into());
        let within = self.lists.within.get(&one.file).map_or(&[][..], Vec::as_slice);
        for _ in 0..ROUNDS {
            let mut grown = false;
            for link in within.iter().map(|link| links.get(*link)) {
                if !runs.contains(&link.target_symbol) || runs.contains(&link.source_symbol) {
                    continue;
                }
                if cx.functions_named(one.file, link.source_symbol).next().is_some_and(is_inside) {
                    runs.insert(link.source_symbol);
                    grown = true;
                }
            }
            if !grown {
                break;
            }
        }
        let mut reached = Vec::new();
        let into = self.lists.into.get(&one.file).map_or(&[][..], Vec::as_slice);
        for link in into.iter().map(|link| links.get(*link)).filter(|link| runs.contains(&link.target_symbol)) {
            // A call inside the composable itself is no screen's.
            if link.source_file == one.file && runs.contains(&link.source_symbol) {
                continue;
            }
            let mut made = self.calls_of(one).iter().filter(|call| call.file == link.source_file);
            let (Some(call), None) = (made.next().copied(), made.next()) else { continue };
            let arg = call.arg(cx, one.index);
            if one.typed && !arg.is_some_and(|arg| arg.starts_with('{')) {
                continue;
            }
            let row = call.call.of(model);
            // A call with fewer arguments than the place of the parameter runs the default.
            let passed = row.args(model).map(|args| args.len()).or(row.arg_count.map(|count| Num::get(count) as usize));
            let left_out = || passed.is_some_and(|passed| passed <= one.index);
            let target = match (arg, default) {
                (Some(arg), _) => cx.stated_target(call.file, call.symbol, arg, rest, one.call.line)?,
                (None, Some(default)) if left_out() => cx.stated_target(one.file, cx.run.texts.keep(SETUP), default, rest, one.call.line)?,
                _ => None,
            };
            if let Some(target) = target {
                reached.push(((link.source_file, link.source_symbol, link.source_line), link.call_name, target));
            }
        }
        reached.into_iter().for_each(|(source, call_name, target)| self.add(source, call_name, target));
        Ok(())
    }

    fn add(&mut self, source: (FileId, Text, u32), call_name: Text, target: Hit) {
        if self.seen.insert((source.0, source.1, source.2, call_name, target.file, target.symbol)) {
            let link = Link::between(source, call_name, target).by(SymbolLinkStrategy::DispatchOf(Str::PARAM_ARG));
            self.found.push(Link { confidence: Some(Confidence::Inferred), ..link });
        }
    }
}

impl<'m> Cx<'_, 'm> {
    /// What the text, an argument or a default, stands for with `rest` called on it, where the scope `symbol` of the file writes
    /// it. Nothing where a rule only guesses it.
    ///
    /// It is `resolveStated` of `handedParameterLinks`.
    fn stated_target(self, file: FileId, symbol: Text, text: &str, rest: &str, line: u32) -> Res<Option<Hit>> {
        let (run, model, texts) = (self.run, self.run.model(), &self.run.texts);
        // An object that the call writes (`{onSubmit:=>save,onSuccess:close}`): the member that is called, then the rest on it.
        if text.starts_with('{') {
            let (key, rest) = rest.split_once('.').unwrap_or((rest, ""));
            let Some(value) = options_member(text, key.trim_end_matches('?')) else { return Ok(None) };
            let rest = rest.strip_prefix('?').map_or(rest, |rest| rest.strip_prefix('.').unwrap_or(rest));
            return self.stated_target(file, symbol, value, rest, line);
        }
        let callback = text.strip_prefix("=>");
        if callback.is_some() && !rest.is_empty() {
            return Ok(None);
        }
        let name = match callback {
            Some(called) => called.to_owned(),
            None if rest.is_empty() => text.to_owned(),
            None => [text, ".", rest].concat(),
        };
        let is_plain = !name.contains('.');
        let mut site = Site::unwritten(file, symbol, texts.keep(&name), line);
        let imports = self.imports_at_line(file, Some(line));
        let head = texts.keep(head_of_name(&name));
        let brings_value = |import: &&model::ImportInfo| !import.is_type && import.executes(model).is_none();
        let binds = |import: &&model::ImportInfo| imports.lists(run, import, head) || self.own_value(import.aliases(model), head).is_some();
        if let Some(import) = imports.iter().filter(brings_value).find(binds) {
            site = Site { kind: CallInfoKind::CrossFile, target: Some(import.source.into()), ..site };
        } else {
            // A local that holds what a factory gives (`const actions = usePlayers()`): the call is on the module of that factory.
            let scopes = [Some(symbol), texts.find(SETUP)].map(|name| name.and_then(|name| self.functions_named(file, name).next()));
            let locals = scopes.into_iter().flatten().flat_map(|scope| scope.of(model).local_types.unwrap_or_default().of(model));
            let held = locals.filter(|local| Text::from(local.name) == head && said(local.r#type).is_none()).find_map(|local| {
                let from = run.text(said(local.from)?);
                Some((local, from, from.split_once('(').map_or(from, |(factory, _)| factory)))
            });
            if let Some((held, from, factory)) = held.filter(|(.., factory)| is_name(factory)) {
                let factory = texts.keep(factory);
                // A name taken out of the result (`const { load } = useMatch()`) is a member of it, not the factory.
                let member = (held.destructured(model).is_some() && is_plain).then(|| js_regex!(r"\)\.([\w$]+)$").first_group(from).unwrap_or(&name));
                let lists_factory = |import: &&model::ImportInfo| imports.lists(run, import, factory);
                if let Some(import) = imports.iter().filter(brings_value).find(lists_factory) {
                    let member = member.map(|member| texts.keep(member));
                    site = Site { kind: CallInfoKind::CrossFile, target: Some(import.source.into()), given_via: Some(factory), member, ..site };
                } else if let Some(member) = member.filter(|_| !imports.iter().any(|import| lists_factory(&import))) {
                    // A factory of this file: the member that it holds is read in place.
                    if let Some(def) = self.factory_member_def(file, factory, texts.keep(member))? {
                        let is_function = self.functions_named(file, def.name).any(|function| function.of(model).line == def.line);
                        if is_function && self.is_callable_symbol(file, def.name) {
                            return Ok(Some(Hit::of(file, def)));
                        }
                    }
                }
            }
        }
        let Some(link) = self.resolve_call_to_definition(site)?.filter(|link| !link.is_guess()) else { return Ok(None) };
        let of_test = || self.is_test_file(link.target_file) && !self.is_test_file(file);
        let target = Hit { file: link.target_file, symbol: link.target_symbol, line: link.target_line };
        Ok((self.is_callable_symbol(link.target_file, link.target_symbol) && !of_test()).then_some(target))
    }
}

/// What the text of an object (`{onSubmit:=>save,onSuccess:close}`) holds under the key.
// port: src/core/symbol-linker.ts#optionsMember@c16eb3bc0d87
fn options_member<'t>(text: &'t str, key: &str) -> Option<&'t str> {
    let mut inner = text.chars();
    inner.next();
    inner.next_back();
    let parts = inner.as_str().split(',').filter_map(|part| part.split_once(':'));
    let value = parts.filter(|(name, _)| !name.is_empty()).find(|(name, _)| *name == key);
    value.map(|(_, value)| value).filter(|value| !value.is_empty())
}

#[cfg(test)]
mod tests {
    use super::super::tests::{after, from_to};
    use super::*;
    use crate::tests::{
        borrowed, call, fields, function, functions, import, imports, link_shown, list, locals, named_functions, param, params, typed, with_run, Given,
        BY_PATH, PATH_HOOKS,
    };

    #[test]
    fn a_member_of_an_object_is_the_text_behind_its_key() {
        let of = |text: &'static str, key| options_member(text, key);
        assert_eq!(of("{onSave:=>save,onClose:close}", "onSave"), Some("=>save"));
        assert_eq!(of("{onSave:=>save,onClose:close}", "onClose"), Some("close"));
        assert_eq!(of("{a:b:c}", "a"), Some("b:c"));
        assert_eq!([of("{a:,a:b}", "a"), of("{:b}", ""), of("{save}", "save"), of("{}", "a"), of("{", "a")], [None; 5]);
        assert_eq!(of("{ a:b}", "a"), None);
    }

    const API: &str = r#""specifiers":["save","close","Api"]"#;

    fn args(args: &[&str]) -> String {
        list("args", &args.iter().map(|arg| format!(r#""{arg}""#)).collect::<Vec<_>>())
    }

    /// `useCup` with these parameters from line 1 to 19, with what it calls itself and what the functions inside it call.
    fn composable(own: &[String], made: &[String], inside: &[(&str, u32, &str)]) -> Vec<String> {
        let mut all = vec![function("useCup", [1, 19], &fields(&[&params(own), &list("calls", made)]))];
        all.extend(inside.iter().map(|(name, line, called)| function(name, [*line, *line], &list("calls", &[call(called, *line, "")]))));
        all
    }

    /// A screen whose function `play` calls the composable on line 2 with this and the function `open` inside it on line 3.
    fn screen(more: &str) -> String {
        let play = function("play", [1, 9], &list("calls", &[call("useCup", 2, more), call("cup.open", 3, "")]));
        fields(&[&functions(&[play, function("close", [11, 12], "")]), &imports(&[import("api.ts", API)])])
    }

    /// Asks about the composable in `use.ts` with the screens, the functions `save`, `close` and `load` of `api.ts` beside them.
    fn on_screens<T>(own: &[String], screens: &[(&str, String)], ask: impl FnOnce(Cx) -> T) -> T {
        let mut files = vec![("use.ts", functions(own)), ("api.ts", named_functions(&["save", "close", "load"]))];
        files.extend(screens.iter().map(|(path, holds)| (*path, holds.clone())));
        let files: Vec<(&str, &str)> = files.iter().map(|(path, holds)| (*path, holds.as_str())).collect();
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &files), ask)
    }

    /// The links that come to those of the screens, each of which calls the composable and `open`, and to these inside `use.ts`.
    fn added(cx: Cx, screens: &[(&str, String)], inside: &[(&str, &str)]) -> Vec<String> {
        let mut links: Vec<Link> = Vec::new();
        for (path, _) in screens {
            links.push(from_to(cx, (path, "play", 2, "useCup"), ("use.ts", "useCup")));
            links.push(from_to(cx, (path, "play", 3, "cup.open"), ("use.ts", "open")));
        }
        links.extend(inside.iter().map(|(from, to)| from_to(cx, ("use.ts", from, 1, to), ("use.ts", to))));
        after(cx, &links, handed_parameter_links).split_off(links.len())
    }

    /// The same for screens that call the composable with these fields.
    fn with_calls(own: &[String], calls: &[(&str, &str)]) -> Vec<String> {
        let screens: Vec<(&str, String)> = calls.iter().map(|(path, more)| (*path, screen(more))).collect();
        on_screens(own, &screens, |cx| added(cx, &screens, &[]))
    }

    #[test]
    fn a_parameter_is_what_every_call_states() {
        let own = composable(&[param("size", ""), param("done", "")], &[call("done", 5, "")], &[]);
        let wanted = ["use.ts useCup:5 done > api.ts save:1"];
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "=>save"])), ("b.ts", &args(&["2", "save"]))]), wanted);
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "save"])), ("b.ts", &args(&["2"]))]), [""; 0], "one states nothing");
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "save"])), ("b.ts", &args(&["2", ""]))]), [""; 0], "one is no name");
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "save"])), ("b.ts", &args(&["2", "nobody"]))]), [""; 0]);
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "save"])), ("b.ts", &args(&["2", "Api.close"]))]), [""; 0]);
        assert_eq!(with_calls(&own, &[]), [""; 0], "nobody calls it");
        // `close` is the function of the screen where the screen does not import it: the import comes first.
        assert_eq!(with_calls(&own, &[("a.ts", &args(&["1", "close"]))]), ["use.ts useCup:5 done > api.ts close:2"]);
        let link = on_screens(&own, &[("a.ts", screen(&args(&["1", "save"])))], |cx| {
            let mut links = Links::default();
            links.add(from_to(cx, ("a.ts", "play", 2, "useCup"), ("use.ts", "useCup")));
            let mut tail = Tail::new(cx, links);
            handed_parameter_links(&mut tail).unwrap();
            let link = *tail.links.iter().last().unwrap().1;
            (link.confidence, link.strategy, link.relation)
        });
        assert_eq!(link, (Some(Confidence::Inferred), SymbolLinkStrategy::DispatchOf(Str::PARAM_ARG), SymbolLinkRelation::Dispatch));
    }

    #[test]
    fn a_test_says_nothing_next_to_a_call_of_production_code() {
        let own = composable(&[param("done", "")], &[call("done", 5, "")], &[]);
        let (save, close) = (args(&["save"]), args(&["close"]));
        assert_eq!(with_calls(&own, &[("a.ts", &save), ("a.test.ts", &close)]), ["use.ts useCup:5 done > api.ts save:1"]);
        assert_eq!(with_calls(&own, &[("a.test.ts", &close)]), ["use.ts useCup:5 done > api.ts close:2"]);
    }

    #[test]
    fn a_default_is_one_more_that_a_caller_picks() {
        let own = |more: &str| composable(&[param("done", more)], &[call("done", 5, "")], &[]);
        let both = |more: &str| {
            let mut own = own(more);
            own.push(function("reset", [30, 31], ""));
            with_calls(&own, &[("a.ts", &args(&["save"])), ("b.ts", "")])
        };
        let (save, reset) = ("use.ts useCup:5 done > api.ts save:1", "use.ts useCup:5 done > use.ts reset:30");
        assert_eq!(both(r#""defaultValue":"reset""#), [save, reset]);
        assert_eq!(both(r#""defaultValue":"() => {}","defaultCallback":"=>reset""#), [save, reset]);
        assert_eq!(both(r#""defaultValue":"nobody""#), [""; 0], "a default that means nothing");
        assert_eq!(both(r#""defaultValue":"() => {}""#), [""; 0]);
        assert_eq!(both(r#""defaultCallback":"""#), [""; 0]);
    }

    #[test]
    fn only_an_unknown_call_on_a_parameter_is_looked_at() {
        let of = |own: &[String], name: &str, more: &str| with_calls(&composable(own, &[call(name, 5, more)], &[]), &[("a.ts", &args(&["save"]))]).len();
        let done = [param("done", "")];
        assert_eq!(of(&done, "done", ""), 1);
        assert_eq!(of(&done, "done", r#""kind":"cross-file""#), 0);
        assert_eq!(of(&done, "size", ""), 0);
        assert_eq!(of(&[param("this", "")], "this", ""), 0);
        assert_eq!(of(&[param("do-ne", "")], "do-ne", ""), 0);
        assert_eq!(of(&[param("done", r#""variadic":true"#)], "done", ""), 0);
        assert_eq!(of(&[typed("done", "Cup")], "done", ""), 0, "its type says what it is");
        assert_eq!(of(&[typed("done", "")], "done", ""), 1);
        // The call that a link has already is not asked about, one that only a reference has is.
        let own = composable(&done, &[call("done", 5, "")], &[]);
        let screens = [("a.ts", screen(&args(&["save"])))];
        let known = |relation| {
            on_screens(&own, &screens, |cx| {
                let known = Link { relation, ..from_to(cx, ("use.ts", "useCup", 5, "done"), ("api.ts", "load")) };
                after(cx, &[from_to(cx, ("a.ts", "play", 2, "useCup"), ("use.ts", "useCup")), known], handed_parameter_links).len() - 2
            })
        };
        assert_eq!([known(SymbolLinkRelation::Calls), known(SymbolLinkRelation::Reference)], [0, 1]);
        // The setup of a component has no caller.
        let setup = [function("<setup>", [1, 19], &fields(&[&params(&done), &list("calls", &[call("done", 5, "")])]))];
        assert_eq!(with_calls(&setup, &[("a.ts", &args(&["save"]))]), [""; 0]);
    }

    #[test]
    fn a_typed_parameter_is_read_out_of_the_objects_that_the_calls_write() {
        let of = |name: &str, arg: &str| with_calls(&composable(&[typed("set", "CupOptions")], &[call(name, 5, "")], &[]), &[("a.ts", &args(&[arg]))]);
        let wanted = |name: &str| vec![format!("use.ts useCup:5 {name} > api.ts save:1")];
        assert_eq!(of("set.onSave", "{size:one,onSave:=>save}"), wanted("set.onSave"));
        assert_eq!(of("set.onSave?", "{onSave:save}"), wanted("set.onSave?"));
        assert_eq!(of("set.api.save", "{api:{save:save}}"), wanted("set.api.save"));
        assert_eq!(of("set.api?.save", "{api:{save:save}}"), wanted("set.api?.save"));
        assert_eq!(of("set.api.save", "{api:{size:one,save:save}}"), [""; 0], "a comma cuts the object inside");
        assert_eq!(of("set.onSave", "{onLoad:save}"), [""; 0]);
        assert_eq!(of("set.onSave.call", "{onSave:=>save}"), [""; 0], "a callback has no members");
        assert_eq!(of("set.onSave", "options"), [""; 0]);
        assert_eq!(of("set", "{onSave:save}"), [""; 0]);
    }

    #[test]
    fn of_two_functions_around_a_call_none_is_the_owner() {
        let around = |outer: &str| {
            let mut own = composable(&[param("done", "")], &[], &[("open", 6, "done")]);
            own.push(function("ring", [3, 9], &params(&[param(outer, "")])));
            with_calls(&own, &[("a.ts", &args(&["save"]))])
        };
        assert_eq!(around("size"), ["use.ts open:6 done > api.ts save:1"]);
        assert_eq!(around("done"), [""; 0]);
    }

    #[test]
    fn each_screen_runs_its_own_where_they_do_not_agree() {
        let own = composable(&[param("size", ""), param("done", "")], &[], &[("load", 4, "done"), ("fetch", 5, "load"), ("open", 6, "fetch")]);
        let asked = |screens: &[(&str, String)], inside: &[(&str, &str)]| on_screens(&own, screens, |cx| added(cx, screens, inside));
        let inside = [("open", "fetch"), ("fetch", "load")];
        let screens = [("a.ts", screen(&args(&["1", "save"]))), ("b.ts", screen(&args(&["1", "close"])))];
        let wanted = ["a.ts play:3 cup.open > api.ts save:1", "b.ts play:3 cup.open > api.ts close:2"];
        assert_eq!(asked(&screens, &inside), wanted);
        assert_eq!(asked(&screens, &inside[..1]), [""; 0], "`open` does not reach `load`");
        // A file with two calls of the composable does not say which one it runs.
        let twice = |second: &str| {
            let calls = [call("useCup", 2, &args(&["1", "save"])), call("useCup", 2, &args(&["1", "load"])), call(second, 4, &args(&["1", "close"]))];
            fields(&[&functions(&[function("play", [1, 9], &list("calls", &calls))]), &imports(&[import("api.ts", API)])])
        };
        let held = |second: &str, name: &str| {
            let screens = [("a.ts", twice(second)), ("b.ts", screen(&args(&["1", "close"])))];
            on_screens(&own, &screens, |cx| {
                let first = from_to(cx, ("a.ts", "play", 2, "useCup"), ("use.ts", "useCup"));
                let mut links = vec![first, first, from_to(cx, ("a.ts", "play", 3, "cup.open"), ("use.ts", "open"))];
                links.push(from_to(cx, ("a.ts", "play", 4, name), ("use.ts", "useCup")));
                links.push(from_to(cx, ("b.ts", "play", 2, "useCup"), ("use.ts", "useCup")));
                links.extend(inside.map(|(from, to)| from_to(cx, ("use.ts", from, 1, to), ("use.ts", to))));
                after(cx, &links, handed_parameter_links).split_off(links.len())
            })
        };
        assert_eq!(held("useCup", "useCup"), [""; 0]);
        assert_eq!(held("useCup", "useNone"), wanted[..1], "a link without its call is none, and the first of a line counts");
    }

    #[test]
    fn a_screen_that_leaves_the_argument_out_runs_the_default() {
        let own = |more: &str| {
            let mut own = composable(&[param("size", ""), param("done", more)], &[], &[("open", 6, "done")]);
            own.push(function("reset", [30, 31], ""));
            own
        };
        let of = |more: &str, call: &str| with_calls(&own(more), &[("a.ts", call), ("b.ts", &args(&["1", "save"]))]);
        let (reset, save) = ("a.ts play:3 cup.open > use.ts reset:30", "b.ts play:3 cup.open > api.ts save:1");
        let default = r#""defaultValue":"reset""#;
        assert_eq!(of(default, &args(&["1"])), [reset, save]);
        assert_eq!(of(default, r#""argCount":1"#), [reset, save]);
        assert_eq!(of(default, r#""argCount":2"#), [save], "it hands something over");
        assert_eq!(of(default, ""), [save], "nobody counted the arguments");
        assert_eq!(of("", &args(&["1"])), [save]);
        // A typed parameter only takes an object.
        let typed_own = {
            let mut own = composable(&[typed("set", "CupOptions")], &[], &[("open", 6, "set.onSave")]);
            own.push(function("reset", [30, 31], ""));
            own
        };
        let calls = [("a.ts", args(&["{onSave:save}"])), ("b.ts", args(&["options"])), ("c.ts", args(&["{onSave:close}"]))];
        let calls = borrowed(&calls);
        assert_eq!(with_calls(&typed_own, &calls), ["a.ts play:3 cup.open > api.ts save:1", "c.ts play:3 cup.open > api.ts close:2"]);
    }

    #[test]
    fn a_caller_is_looked_for_six_rounds_deep() {
        // Every round finds one more, since the links stand in the order of the callers.
        let names = ["r8", "r7", "r6", "r5", "r4", "r3", "r2", "r1", "open"];
        let inside: Vec<(&str, u32, &str)> = (2..).zip(names).map(|(line, name)| (name, line, if name == "open" { "done" } else { "none" })).collect();
        let own = composable(&[param("done", "")], &[], &inside);
        let screens = [("a.ts", screen(&args(&["save"]))), ("b.ts", screen(&args(&["close"])))];
        on_screens(&own, &screens, |cx| {
            let mut links = vec![from_to(cx, ("a.ts", "play", 2, "useCup"), ("use.ts", "useCup"))];
            links.push(from_to(cx, ("b.ts", "play", 2, "useCup"), ("use.ts", "useCup")));
            links.extend(names.windows(2).map(|pair| from_to(cx, ("use.ts", pair[0], 1, pair[1]), ("use.ts", pair[1]))));
            links.extend(names.iter().map(|name| from_to(cx, ("a.ts", name, 5, "run"), ("use.ts", name))));
            let found = after(cx, &links, handed_parameter_links).split_off(links.len());
            let mut callers: Vec<&str> = found.iter().map(|link| link.split([' ', ':']).nth(1).unwrap()).collect();
            callers.sort_unstable();
            assert_eq!(callers, ["open", "r1", "r2", "r3", "r4", "r5", "r6"]);
        });
    }

    #[test]
    fn a_stated_name_is_looked_up_where_it_is_written() {
        let local = |name: &str, from: &str, more: &str| param(name, &fields(&[&format!(r#""from":"{from}""#), more]));
        let held = [
            local("one", "useClubs(1)", ""),
            local("load", "useClubs()", r#""destructured":true"#),
            local("renamed", "useClubs().load", r#""destructured":true"#),
            local("kickoff", "useMatch()", r#""destructured":true"#),
            local("start", "useMatch(1).kickoff", r#""destructured":true"#),
            local("odd", "clubs[0]", r#""destructured":true"#),
            local("typedOne", "useClubs()", r#""type":"Clubs""#),
        ];
        let club = fields(&[
            &functions(&[
                function("play", [1, 9], &locals(&held)),
                function("useMatch", [11, 19], ""),
                function("kickoff", [12, 13], ""),
                function("<setup>", [1, 40], &locals(&[local("two", "useClubs()", "")])),
                function("own", [31, 32], ""),
            ]),
            &imports(&[
                import("clubs.ts", r#""specifiers":["useClubs","save"],"aliases":{"keep":"save"}"#),
                import("types.ts", r#""specifiers":["own"],"isType":true"#),
            ]),
        ]);
        let clubs = functions(&[function("useClubs", [1, 9], ""), function("load", [2, 3], ""), function("save", [11, 12], "")]);
        let files = [("club.ts", club.as_str()), ("clubs.ts", &clubs), ("types.ts", ""), ("club.test.ts", &named_functions(&["check"]))];
        with_run(Given::of(&PATH_HOOKS, BY_PATH, &files), |cx| {
            let of = |text: &str, rest: &str| {
                cx.stated_target(cx.file_of("club.ts"), cx.name("play"), text, rest, 5)
                    .unwrap()
                    .map(|hit| link_shown(cx.run, &Link::between((cx.file_of("club.ts"), Text::EMPTY, 0), Text::EMPTY, hit)))
            };
            let is = |text: &str| Some(text.to_owned());
            assert_eq!(of("one", "load"), is("clubs.ts load:2"), "a member of what a factory gives");
            assert_eq!(of("two", "load"), is("clubs.ts load:2"), "a local of the setup");
            assert_eq!(of("load", ""), is("clubs.ts load:2"));
            assert_eq!(of("renamed", ""), is("clubs.ts load:2"), "the member behind the call, not the name");
            assert_eq!(of("kickoff", ""), is("club.ts kickoff:12"), "a factory of the file itself");
            assert_eq!(of("start", ""), is("club.ts kickoff:12"));
            assert_eq!(of("keep", ""), is("clubs.ts save:11"), "an import under another name");
            assert_eq!(of("own", ""), is("club.ts own:31"), "an import of types brings no value");
            assert_eq!(of("=>save", ""), is("clubs.ts save:11"));
            assert_eq!([of("=>save", "call"), of("odd", ""), of("typedOne", "load"), of("nobody", "")], [None, None, None, None]);
        });
    }
}
