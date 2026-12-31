//! What a body says of the types of its names: `club := &Club{}`, `var club Club`, `for _, club := range clubs`.

use std::borrow::Cow;

use file_program::{add_once, Body, Local, Param};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{split_top_level, trim, trim_start, Ordered, Split};

use crate::element_types::{collection_built, element_of, element_type, expression_type, holder_type, literal_type, named_type, names_type, Env, Kind};
use crate::generics::{callback_takes, LibraryResult};
use crate::initializer::{
    assigns_to, field_alias, initializer_type, is_written_type, listed, names_of, single_call, spaceless, statements, without_end, without_type_arguments,
    Constructors,
};
use crate::syntax::{closing, is_type_keyword, without_space};
use crate::text::Text;
use crate::whole::{declares_by_value, whole_statement};

/// The receiver of a method.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Receiver<'t> {
    pub name: Option<&'t str>,
    pub of: &'t str,
}

/// What a name takes its value from, with the type arguments of the call that it is.
type Source<'t> = (Cow<'t, str>, Option<GenericCall<'t>>);

/// What a call says of the type parameters of the function that it calls.
#[derive(Debug, Default, Clone, PartialEq)]
struct GenericCall<'t> {
    type_arguments: Vec<Cow<'t, str>>,
    argument_types: Option<Vec<Option<Cow<'t, str>>>>,
}

/// What some ways of binding a name bound it to, and how many times.
#[derive(Default)]
struct Bindings<'t> {
    to: Vec<Cow<'t, str>>,
    count: u32,
    /// The ones of a `range` with one variable: a place, a key, or what comes of a channel.
    received: u32,
}

impl<'t> Bindings<'t> {
    // port: src/extractors/plugins/go/locals.ts#bind@5486de910968
    fn add(&mut self, to: Cow<'t, str>) {
        self.count += 1;
        add_once(&mut self.to, to);
    }
}

/// What a function is given beside its body.
pub struct Given<'e, 't> {
    pub env: &'e Env<'t>,
    pub receiver: Option<Receiver<'t>>,
    /// The parameters' types as they are written.
    pub written: LookupMap<Cow<'t, str>, Cow<'t, str>>,
    /// The generic functions of a library by the name that they are called by, and what says the type of their result.
    pub library: &'e LookupMap<String, LibraryResult>,
}

/// The names of a body, with what it says of each. The order in which they come is the order in which they are told.
pub struct Scope<'e, 't> {
    pub given: Given<'e, 't>,
    pub params: Vec<Param<'t>>,
    /// Every name that the body declares.
    pub declared: Ordered<&'t str, ()>,
    /// The types that are written for a name.
    seen: Ordered<&'t str, Vec<Cow<'t, str>>>,
    /// The names that are bound to something of no type that is told here, and how many times.
    unknown: LookupMap<&'t str, u32>,
    /// The ones of them that are no collection that is built here.
    opaque: LookupSet<&'t str>,
    /// The collections that are built here.
    shapes: LookupMap<&'t str, Vec<Cow<'t, str>>>,
    /// The calls and the fields that a name takes its value from.
    calls: Ordered<&'t str, Vec<Source<'t>>>,
    /// The expression whose element a name is.
    elements: Ordered<&'t str, Bindings<'t>>,
    element_calls: LookupMap<(&'t str, String), Option<GenericCall<'t>>>,
    /// The type with a name whose element a name is.
    holders: Ordered<&'t str, Bindings<'t>>,
    /// The name that a name is a copy of.
    aliases: Ordered<&'t str, Bindings<'t>>,
}

/// A type without what makes it a pointer: a call of a member does not tell them apart.
///
// port: src/extractors/plugins/go/locals.ts#bareType@0404b27550f9
fn bare(of: &str) -> &str {
    of.strip_prefix(['*', '&']).unwrap_or(of)
}

impl<'e, 't> Scope<'e, 't> {
    /// Reads a body.
    ///
    // port: src/extractors/plugins/go/locals.ts#extractGoLocalTypes@58a9d5d54dd9
    pub fn read(text: &Text<'t>, body: &Body<'t>, params: Vec<Param<'t>>, given: Given<'e, 't>) -> Self {
        let mut scope = Scope {
            given,
            params,
            declared: Ordered::default(),
            seen: Ordered::default(),
            unknown: LookupMap::new(),
            opaque: LookupSet::new(),
            shapes: LookupMap::new(),
            calls: Ordered::default(),
            elements: Ordered::default(),
            element_calls: LookupMap::new(),
            holders: Ordered::default(),
            aliases: Ordered::default(),
        };
        let first = body.line as usize - 1;
        let end = first + body.raw.len();
        for (at, line) in body.lines().enumerate().filter(|(_, line)| line.contains('=') || line.contains("var")) {
            for own in statements(line) {
                // The lines behind are read for the names that they declare in their turn.
                let statement = if declares_by_value(own) { whole_statement(text, own, first + at + 1..end) } else { own };
                scope.statement(statement, own);
            }
        }
        scope
    }

    /// The type of a parameter as it is written.
    pub fn param_type(&self, name: &str) -> Option<Cow<'t, str>> {
        let param = || self.params.iter().find(|param| param.name == name).and_then(|param| param.of.as_ref());
        self.given.written.get(name).or_else(param).filter(|of| !of.is_empty()).cloned()
    }

    pub fn is_param(&self, name: &str) -> bool {
        self.params.iter().any(|param| param.name == name)
    }

    fn is_receiver(&self, name: &str) -> bool {
        self.given.receiver.is_some_and(|receiver| receiver.name == Some(name))
    }

    fn constructors(&self) -> &'e Constructors<'t> {
        &self.given.env.results
    }

    /// The type of a name as far as the body and what is around it say one.
    pub fn type_of(&self, name: &str) -> Option<Cow<'t, str>> {
        if self.opaque.contains(name) {
            return None;
        }
        let stated = || self.seen.get(name).into_iter().chain(self.shapes.get(name)).flatten();
        if let Some(first) = stated().next() {
            return stated().all(|of| bare(of) == bare(first)).then(|| first.clone());
        }
        if self.unknown.contains_key(name) {
            return None;
        }
        if let Some(of) = self.param_type(name) {
            return Some(of);
        }
        match self.given.receiver {
            Some(Receiver { name: Some(receiver), of }) if receiver == name => Some(of.into()),
            _ => self.given.env.variables.get(name).cloned(),
        }
    }

    /// Whether a name stands for a value, so that it is no package before a `.`.
    fn is_value(&self, name: &str) -> bool {
        self.unknown.contains_key(name)
            || self.seen.contains(name)
            || self.shapes.contains_key(name)
            || self.is_param(name)
            || self.is_receiver(name)
            || self.given.env.variables.contains_key(name)
    }

    fn is_bound(&self, name: &str) -> bool {
        self.is_value(name) || self.calls.contains(name) || self.aliases.contains(name) || self.holders.contains(name) || self.elements.contains(name)
    }

    fn expression(&self, text: &'t str) -> Option<Cow<'t, str>> {
        expression_type(text, self.given.env, &|name| self.type_of(name))
    }

    fn element(&self, text: &'t str) -> Option<Cow<'t, str>> {
        element_type(text, self.given.env, &|name| self.type_of(name))
    }

    /// `lo.ErrorsAs[*Foul](err)`, `lo.Find(clubs, func(c Club) bool {`: the first result of a function of a library is a type
    /// argument that is written, or what the function that it is handed takes.
    fn library_type(&self, value: &'t str) -> Option<Cow<'t, str>> {
        if self.given.library.is_empty() {
            return None;
        }
        let head = js_regex!(r"^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*([[(])").exec(value, 0)?;
        let at = *self.given.library.get(&[head.get(1)?, ".", head.get(2)?].concat())?;
        if self.is_bound(head.get(1)?) {
            return None;
        }
        match (at, head.get(3)?) {
            (LibraryResult::Argument(at), "[") => self.generic_call(value)?.type_arguments.into_iter().nth(at).filter(|of| names_type(of)),
            (LibraryResult::Taken(before), "(") => callback_takes(value).filter(|of| names_type(of)).map(|of| [before, of].concat().into()),
            _ => None,
        }
    }

    /// `Pick[*Club](raw)` and `Pick(raw)`: the type arguments that a call writes, and the types of its arguments.
    ///
    // port: src/extractors/plugins/go/locals.ts#genericCall@6b79bd82b7bd
    fn generic_call(&self, value: &'t str) -> Option<GenericCall<'t>> {
        let text = without_end(value);
        let head = js_regex!(r"^([A-Za-z_]\w*)(?:\.([A-Za-z_]\w*))?\s*(\[)?").exec(text, 0)?;
        if head.get(1).is_some_and(is_type_keyword) || head.get(2).is_some() && head.get(1).is_some_and(|name| self.is_value(name)) {
            return None;
        }
        let mut rest = trim_start(&text[head.end() - usize::from(head.get(3).is_some())..]);
        let mut call = GenericCall::default();
        if rest.starts_with('[') {
            let close = closing(rest, 0)?;
            let parts = listed(&rest[1..close]);
            if parts.is_empty() || !parts.iter().all(|part| is_written_type(part)) {
                return None;
            }
            call.type_arguments = parts.into_iter().map(without_space).collect();
            rest = trim_start(&rest[close + 1..]);
        }
        if !rest.starts_with('(') || closing(rest, 0)? + 1 != rest.len() {
            return None;
        }
        let types: Vec<Option<Cow<'t, str>>> = arguments(&rest[1..rest.len() - 1]).into_iter().map(|argument| self.argument_type(argument)).collect();
        call.argument_types = types.iter().any(Option::is_some).then_some(types);
        (!call.type_arguments.is_empty() || call.argument_types.is_some()).then_some(call)
    }

    fn argument_type(&self, argument: &'t str) -> Option<Cow<'t, str>> {
        match literal_type(argument) {
            Some(of) if argument.starts_with('&') => Some(["*", &without_space(of)].concat().into()),
            Some(of) => Some(without_space(of)),
            None => self.expression(argument).map(|of| spaceless(&of)),
        }
    }

    /// Notes a name with the type that is written for it, or that there is none.
    fn record(&mut self, name: &'t str, of: Option<Cow<'t, str>>) {
        if name == "_" {
            return;
        }
        self.declared.set(name, ());
        if let Some(of) = of {
            add_once(self.seen.get_or_set(name, Vec::new), spaceless(&of));
        } else {
            *self.unknown.entry(name).or_default() += 1;
            self.opaque.insert(name);
        }
    }

    fn bind_element(&mut self, name: &'t str, holder: Cow<'t, str>, is_received: bool) {
        let bindings = self.holders.get_or_set(name, Bindings::default);
        bindings.add(holder);
        bindings.received += u32::from(is_received);
        self.record(name, None);
    }

    /// Notes one of the names that a value is given to.
    fn initialize(&mut self, name: &'t str, value: &'t str, index: usize, count: usize) {
        let is_first = index == 0;
        let mut of = initializer_type(value, index, count, Some(self.constructors())).or_else(|| if is_first { self.library_type(value) } else { None });
        if of.is_none() && is_first && name != "_" {
            // A collection that is built here has its type for the loops over it, and is not told.
            if let Some(built) = collection_built(value) {
                self.declared.set(name, ());
                self.unknown.entry(name).or_default();
                add_once(self.shapes.entry(name).or_default(), without_space(built));
                return;
            }
            of = self.element(value);
            if of.is_none() {
                if let Some(holder) = holder_type(value, self.given.env, &|name| self.type_of(name)) {
                    return self.bind_element(name, holder, false);
                }
            }
        }
        if of.is_none() && is_first && count == 1 && name != "_" {
            let copied = js_regex!(r"^\s*&?\s*([A-Za-z_]\w*)\s*;?\s*$").first_group(value);
            if let Some(copied) = copied.filter(|copied| *copied != name && !is_type_keyword(copied) && !matches!(*copied, "nil" | "true" | "false" | "iota")) {
                self.aliases.get_or_set(name, Bindings::default).add(copied.into());
                return self.record(name, None);
            }
        }
        let call =
            if of.is_none() && is_first && name != "_" { single_call(value).map(Cow::Owned).or_else(|| field_alias(value).map(Cow::Borrowed)) } else { None };
        let Some(call) = call else { return self.record(name, of) };
        self.declared.set(name, ());
        // Two calls of one name that bind other types say nothing of them.
        let generic = self.generic_call(value);
        let calls = self.calls.get_or_set(name, Vec::new);
        match calls.iter_mut().find(|known| known.0 == call) {
            Some(known) if known.1 != generic => known.1 = None,
            Some(_) => {}
            None => calls.push((call, generic)),
        }
    }

    /// `own` is what the line of the statement holds of it.
    fn statement(&mut self, statement: &'t str, own: &'t str) {
        if let Some(range) = js_regex!(r"^\s*for\s+([A-Za-z_]\w*)\s*(?:,\s*([A-Za-z_]\w*)\s*)?:=\s*range\s+(.+?)\s*\{?\s*$").exec(statement, 0) {
            return self.range(range.get(1).unwrap_or_default(), range.get(2), range.get(3).unwrap_or_default());
        }
        if let Some(init) = js_regex!(r"^\s*(?:else\s+)?(?:if|switch)\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.+)$").exec(statement, 0) {
            if self.header(&names_of(init.get(1).unwrap_or_default()), init.get(2).unwrap_or_default()) {
                return;
            }
        }
        let mut rest = own;
        let short = js_regex!(r"^\s*([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=\s*(.*)$").exec(statement, 0);
        if let Some(short) = short.filter(|_| !js_regex!(r"^\s*(?:if|for|switch|select|go|defer|return|case)\b").test(statement)) {
            rest = own.split_once(":=").map_or("", |(_, value)| value);
            self.initialize_all(&names_of(short.get(1).unwrap_or_default()), short.get(2).unwrap_or_default());
        } else if let Some(var) = js_regex!(r"^\s*var\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(.*)$").exec(statement, 0) {
            let names = names_of(var.get(1).unwrap_or_default());
            let tail = trim(var.get(2).unwrap_or_default());
            if let Some(value) = tail.strip_prefix('=') {
                return self.initialize_all(&names, value);
            }
            let of = Some(trim(tail.split('=').next().unwrap_or_default())).filter(|of| !of.is_empty() && !of.starts_with('('));
            return names.into_iter().for_each(|name| self.record(name, of.map(Cow::Borrowed)));
        }
        // What the head of a block or a function without a name declares: its type is not read, but it hides others.
        for names in js_regex!(r"([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*:=", "g").match_all(rest).filter_map(|found| found.get(1)) {
            names_of(names).into_iter().for_each(|name| self.record(name, None));
        }
    }

    fn initialize_all(&mut self, names: &[&'t str], value: &'t str) {
        for (index, name) in names.iter().enumerate() {
            self.initialize(name, value, index, names.len());
        }
    }

    /// `for _, club := range clubs {`: the second name is the element of the collection.
    fn range(&mut self, first: &'t str, second: Option<&'t str>, over: &'t str) {
        let ranged = self.expression(over).or_else(|| if js_regex!(r"^[A-Za-z_][\w.]*\{").test(over) { literal_type(over).map(Cow::Borrowed) } else { None });
        let ranged = ranged.or_else(|| self.library_type(over));
        let element = ranged.as_ref().and_then(element_of);
        let holder = if element.is_some() { None } else { ranged.as_ref().and_then(named_type) };
        let is_channel = element.as_ref().is_some_and(|(kind, _)| *kind == Kind::Channel);
        let value = element.map(|(_, value)| value);
        let Some(second) = second else {
            return match holder.filter(|_| first != "_") {
                Some(holder) => self.bind_element(first, holder, true),
                None => self.record(first, value.filter(|_| is_channel)),
            };
        };
        self.record(first, None);
        let is_untold = value.is_none() && holder.is_none();
        match holder.filter(|_| second != "_") {
            Some(holder) => self.bind_element(second, holder, false),
            None => self.record(second, value.filter(|_| !is_channel)),
        }
        if !is_untold || second == "_" {
            return;
        }
        if let Some(from) = range_source(over) {
            let generic = self.generic_call(over);
            let known = self.element_calls.entry((second, from.clone())).or_insert_with(|| generic.clone());
            if *known != generic {
                *known = None;
            }
            self.elements.get_or_set(second, Bindings::default).add(from.into());
        }
    }

    /// `if club, ok := clubs[id]; ok {`: whether what stands before the `;` is read here.
    fn header(&mut self, names: &[&'t str], value: &'t str) -> bool {
        if let Some(element) = self.element(value) {
            for (index, name) in names.iter().enumerate() {
                self.record(name, (index == 0).then(|| element.clone()));
            }
            return true;
        }
        let known = self.library_type(value);
        // A name that is bound already is read again only where this says no type of its own, or the one that is known.
        let is_free = |(index, name): (usize, &&'t str)| {
            if !self.is_bound(name) {
                return true;
            }
            let of = initializer_type(value, index, names.len(), Some(self.constructors())).or_else(|| known.clone().filter(|_| index == 0));
            if index > 0 && !of.as_ref().is_some_and(|of| names_type(of)) {
                return true;
            }
            let stated = self.seen.get(name).map_or(&[][..], |stated| &stated[..]);
            of.is_some_and(|of| !of.is_empty() && !self.unknown.contains_key(name) && matches!(stated, [one] if *one == spaceless(&of)))
        };
        let is_guard = js_regex!(r"\.\(\s*type\s*\)\s*\{?\s*$").test(value);
        let is_read = !is_guard && (known.is_some() || !js_regex!(r"^\s*[A-Za-z_][\w.]*\s*\[").test(value)) && names.iter().enumerate().all(is_free);
        if is_read {
            self.initialize_all(names, value);
        }
        is_read
    }

    /// The names whose type the body says, or what gives it.
    pub fn locals(&self, body: &Body<'t>) -> Vec<Local<'t>> {
        let mut all = Vec::new();
        for (name, types) in self.seen.rows() {
            let of = &types[0];
            if self.unknown.contains_key(name) || !types.iter().all(|one| bare(one) == bare(of)) || self.calls.contains(name) {
                continue;
            }
            let param = self.params.iter().find(|param| param.name == *name).map(|param| param.of.as_deref().unwrap_or_default());
            if param.is_none_or(|param| param.strip_prefix('*').unwrap_or(param) == bare(of)) {
                all.push(Local { name: (*name).into(), of: of.clone(), ..Local::default() });
            }
        }
        let is_assigned = |name: &str| {
            body.lines()
                .any(|line| !js_regex!(r"^\s*var\s").test(line) && line.contains('=') && statements(line).iter().any(|statement| assigns_to(statement, name)))
        };
        // What a call gives as `err` is told only where the body asks it for something.
        let is_error_read = || body.lines().any(|line| js_regex!(r"(?<![\w.])err\s*\.|(?::=|[^=!<>:]=)\s*&?err\b(?!\s*[.(])|&err\b").test(line));
        for (name, calls) in self.calls.rows() {
            if self.unknown.contains_key(name) || self.seen.contains(name) || self.is_param(name) || *name == "err" && !is_error_read() {
                continue;
            }
            for (from, generic) in calls {
                let is_member = js_regex!(r"^[a-z_]\w*(?:\.[A-Za-z_]\w*)+$").test(&**from) && !is_assigned(name);
                all.push(Local { is_member, ..typed_by(name, from, generic.as_ref()) });
            }
        }
        let is_told = |name: &str| self.seen.contains(name) || self.calls.contains(name) || self.is_param(name) || self.is_receiver(name);
        // A name that is bound in another way too says nothing.
        let is_all = |name: &str, bindings: &Bindings| self.unknown.get(name).copied().unwrap_or(0) == bindings.count;
        for (name, elements) in self.elements.rows() {
            if is_told(name) || !is_all(name, elements) {
                continue;
            }
            for from in &elements.to {
                let generic = self.element_calls.get(&(*name, from.to_string())).and_then(Option::as_ref);
                all.push(Local { is_element: true, ..typed_by(name, from, generic) });
            }
        }
        for (name, holders) in self.holders.rows() {
            let [holder] = &holders.to[..] else { continue };
            if is_told(name) || self.elements.contains(name) || !is_all(name, holders) || holders.received != 0 && holders.received != holders.count {
                continue;
            }
            all.push(Local { name: (*name).into(), element_of: Some(holder.clone()), received: holders.received != 0, ..Local::default() });
        }
        for (name, aliases) in self.aliases.rows() {
            let [alias] = &aliases.to[..] else { continue };
            if is_told(name) || self.elements.contains(name) || !is_all(name, aliases) || is_assigned(name) {
                continue;
            }
            all.push(Local { name: (*name).into(), alias_of: Some(alias.clone()), ..Local::default() });
        }
        all
    }
}

/// The arguments of a call. Behind the comma that ends them stands none; another empty one is a string of several lines.
fn arguments(list: &str) -> Vec<&str> {
    let mut all = split_top_level(list, Split { trim: true, ..Split::default() });
    if all.last() == Some(&"") {
        all.pop();
    }
    all
}

/// A name whose type the callee of a call has.
fn typed_by<'t>(name: &'t str, from: &Cow<'t, str>, generic: Option<&GenericCall<'t>>) -> Local<'t> {
    let generic = generic.cloned().unwrap_or_default();
    Local { name: name.into(), from: Some(from.clone()), type_arguments: generic.type_arguments, argument_types: generic.argument_types, ..Local::default() }
}

/// What a loop goes over, as a chain that can be typed: `r.Clubs`, `Load()`, `league.Club(id).Players()`.
///
// port: src/extractors/plugins/go/locals.ts#rangeSource@1fd697f0c9c3
fn range_source(expression: &str) -> Option<String> {
    let text = trim(expression);
    let text = without_type_arguments(text.strip_prefix('&').unwrap_or(text));
    if js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$").test(&*text) {
        return Some(text.into_owned());
    }
    let mut at = js_regex!(r"^[A-Za-z_]\w*").exec(&*text, 0)?.end();
    let mut chain = text[..at].to_string();
    let mut has_call = false;
    if !text[at..].starts_with(['(', '.']) {
        return None;
    }
    while at < text.len() {
        if !text[at..].starts_with('(') || has_call && text[..at].ends_with(')') {
            let step = js_regex!(r"^\.([A-Za-z_]\w*)").exec(&text[at..], 0)?;
            chain.push_str(step.as_str());
            at += step.end();
        }
        if text[at..].starts_with('(') {
            at = closing(&text, at)? + 1;
            chain.push_str("()");
            has_call = true;
        }
    }
    has_call.then_some(chain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str, params: &[(&'static str, &'static str)]) -> Vec<String> {
        let lines = source.split('\n').count() as u32;
        with_text(source, |text| {
            let mut env = Env::default();
            env.fields.entry("League".into()).or_default().insert("clubs".into(), "[]*Club".into());
            env.fields.entry("League".into()).or_default().insert("squad".into(), "Squad".into());
            env.results.insert("NewClub".into(), vec![Some("*Club".into()), Some("error".into())]);
            let mut library = LookupMap::new();
            for (name, result) in
                [("lo.ErrorsAs", LibraryResult::Argument(0)), ("lo.Find", LibraryResult::Taken("")), ("lo.Filter", LibraryResult::Taken("[]"))]
            {
                library.insert(name.to_string(), result);
            }
            let params = params.iter().map(|(name, of)| Param { name: (*name).into(), of: Some((*of).into()), ..Param::default() }).collect();
            let body = text.body(0, lines, None);
            let given = Given { env: &env, receiver: Some(Receiver { name: Some("l"), of: "League" }), written: LookupMap::new(), library: &library };
            let scope = Scope::read(text, &body, params, given);
            let tell = |local: Local| {
                let mut told = format!("{} {}", local.name, local.of);
                for (sign, text) in [("<-", local.from), ("=", local.alias_of), ("in ", local.element_of)] {
                    text.into_iter().for_each(|text| told += &format!("{sign}{text}"));
                }
                for (sign, is) in [(" element", local.is_element), (" member", local.is_member), (" received", local.received)] {
                    told += if is { sign } else { "" };
                }
                if !local.type_arguments.is_empty() || local.argument_types.is_some() {
                    told += &format!(" {:?} {:?}", local.type_arguments, local.argument_types.unwrap_or_default());
                }
                told
            };
            scope.locals(&body).into_iter().map(tell).collect()
        })
    }

    #[test]
    fn a_declaration_says_the_type() {
        let source = "a := &Club{Name: \"x\"}\nvar b, c [] Club\nvar d = new(Car); e, err := NewClub(1)\nf := NewClub\ng := 5\nvar h Club = x\nif i, ok := x.(*Car); ok {";
        assert_eq!(told(source, &[]), ["a *Club", "b []Club", "c []Club", "d *Car", "e *Club", "err error", "h Club", "i *Car", "f =NewClub"]);
    }

    #[test]
    fn a_call_and_a_field_give_the_type() {
        let source =
            "a := repo.Find(id)\nb := l.squad\nc := l.squad\nc = other\nd := Pick[*Club](x, &Car{})\ne, err := repo.All()\nf := l.repo.Find(1)\nf := 5";
        assert_eq!(
            told(source, &[]),
            ["a <-repo.Find()", "b <-l.squad member", "c <-l.squad", "d <-Pick() [\"*Club\"] [None, Some(\"*Car\")]", "e <-repo.All()"]
        );
        assert_eq!(told("err := a()\nreturn err.Error()", &[]), ["err <-a()"]);
    }

    #[test]
    fn a_loop_gives_the_element() {
        let source = "for _, a := range l.clubs {\nfor _, b := range l.other.All() {\nfor c := range l.squad {\nfor _, d := range l.squad {\ne := l.clubs[0]\ng := make([]Club, 2)\nfor _, h := range g {\ni := h\nfor _, j := range Load(Car{}) {";
        assert_eq!(
            told(source, &[]),
            ["a *Club", "e *Club", "h Club", "b <-l.other.All() element", "j <-Load() element [] [Some(\"Car\")]", "c in Squad received", "d in Squad", "i =h"]
        );
    }

    #[test]
    fn a_name_that_says_two_things_is_left_out() {
        assert_eq!(told("a := &Club{}\na := Club{}\nb := &Club{}\nb := &Car{}\nc := &Car{}", &[("c", "*Club"), ("a", "Club")]), ["a *Club"]);
        assert_eq!(
            told("if a := NewCar(); a != nil {\nif a := NewCar(); a {\nswitch b := x.(type) {\nx = func() { d := 1; e, f := 2 }", &[]),
            ["a <-NewCar()"; 0]
        );
        assert_eq!(told("if a, ok := lo.ErrorsAs[Foul](x); ok {\nif a, ok := lo.ErrorsAs[Foul](y); ok {", &[]), ["a Foul"]);
    }

    #[test]
    fn a_value_goes_on_over_lines() {
        let source = "a, err := NewClub(Car{\n\tName: \"x\",\n})\nb := repo.\n\tFind(\n\tid)\nif c := l.repo.Find(\n\tid,\n); c {\nfor _, d := range l.All(\n) {\ne := []*Car{\n{},\n}\nf := e[0]\ng := Pick(\n`\n`, &Car{},\n)";
        assert_eq!(
            told(source, &[]),
            ["a *Club", "err error", "f *Car", "b <-repo.Find()", "c <-l.repo.Find()", "g <-Pick() [] [None, Some(\"*Car\")]", "d <-l.All() element"]
        );
        // What a function inside declares is read on its own lines.
        assert_eq!(told("a := l.With(func() {\n\ta := 5\n\tb := &Car{}\n})\nc := NewClub(\n", &[]), ["b *Car"]);
    }

    #[test]
    fn a_function_of_a_library_gives_what_its_callback_takes() {
        let source = "a, ok := lo.Find(l.all, func(club *Club) bool {\n\treturn club.Has(\"a\")\n})\nb := lo.Filter(l.all, func(car Car, _ int) bool { return true })\nfor _, c := range b {\nfor _, d := range lo.Filter(l.all, func(car Car, _ int) bool {\n\treturn true\n}) {\ne := lo.Find(l.all, isHome)\nf := lo.Find(l.all, func(a, b Car) bool { return true })\ng := lo.Find(l.all, func(n int) bool { return true })";
        assert_eq!(told(source, &[]), ["a *Club", "b []Car", "c Car", "d Car", "e <-lo.Find()", "f <-lo.Find()", "g <-lo.Find()"]);
    }

    #[test]
    fn a_loop_goes_over_a_chain() {
        for (text, chain) in [
            ("&l.clubs", Some("l.clubs")),
            ("Load(a, b)", Some("Load()")),
            ("l.Club(id).Players()", Some("l.Club().Players()")),
            ("a.b().c", Some("a.b().c")),
            ("a()()", None),
            ("a[0]", None),
            ("5", None),
            ("a.b(", None),
            ("f[int](x)", Some("f()")),
        ] {
            assert_eq!(range_source(text).as_deref(), chain, "{text}");
        }
    }
}
