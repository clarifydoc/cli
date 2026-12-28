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
