//! The types of names that a loop, a closure, a pattern or a chain of the standard library gives its value: `for club in &clubs`,
//! `clubs.iter().map(|club| …)`, `if let Some(club) = found`.
//!
//! Each is read of types as they are written in the file. A name that is bound to two types has none.

use std::borrow::Cow;

use file_core::Line;
use file_program::{add_once, Call, Code, Forms, Function, Local};
use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{closing, trim, trim_end, trim_start, Hidden, Ordered};

use crate::path_receivers::{self, owner_before};
use crate::syntax::closing_in_code;
use crate::type_steps::{bare, class_of, payload, step_from, yield_of, Stated, Yield};

/// A part of a body that ends at a `;`, a `{` or a `}` outside of brackets.
#[derive(Debug, PartialEq, Eq)]
struct Segment<'t> {
    text: &'t str,
    /// How many blocks are open around it.
    depth: i32,
}

// port: src/extractors/plugins/rust/element-types.ts#segments@90257f4fd3d9
fn segments(text: &str) -> Vec<Segment<'_>> {
    let mut out = Vec::new();
    let (mut depth, mut brackets, mut start) = (0, 0, 0);
    let mut end_at = |start: usize, end: usize, depth: i32| {
        let text = trim(&text[start..end]);
        if !text.is_empty() {
            out.push(Segment { text, depth });
        }
    };
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            b'(' | b'[' => brackets += 1,
            b')' | b']' => brackets -= 1,
            b';' | b'{' | b'}' if brackets <= 0 => {
                end_at(start, at, depth);
                depth += i32::from(byte == b'{') - i32::from(byte == b'}');
                start = at + 1;
            }
            _ => {}
        }
    }
    end_at(start, text.len(), depth);
    out
}

/// The names that a pattern binds.
///
// port: src/extractors/plugins/rust/element-types.ts#closureNames@063927aa7053
fn names_of(pattern: &str) -> Vec<&str> {
    let names = js_regex!(r"(?<![\w:])([a-z_]\w*)\b(?!\s*[:(])", "g").match_all(pattern).filter_map(|name| name.get(1));
    names.filter(|name| !matches!(*name, "mut" | "ref" | "_")).collect()
}

/// The types of a name, one of them unknown perhaps.
type Types<'t> = Vec<Option<Cow<'t, str>>>;

/// What is known of the names of a body.
struct Names<'t, 's> {
    stated: &'s Stated<'t>,
    /// The type of `self`.
    own: Option<&'t str>,
    /// The types that each is bound to, and how many times it is bound.
    bound: Ordered<&'t str, (Types<'t>, usize)>,
    /// What loops take a name from where no type is known, and how many of them there are.
    elements: Ordered<&'t str, (Vec<String>, usize)>,
}

impl<'t> Names<'t, '_> {
    fn bind(&mut self, name: &'t str, of: Option<Cow<'t, str>>) {
        if name == "_" || name == "self" {
            return;
        }
        let of = of.map(|of| match of {
            Cow::Borrowed(of) => bare(of).into(),
            Cow::Owned(of) => bare(&of).to_owned().into(),
        });
        let (types, count) = self.bound.get_or_set(name, Default::default);
        *count += 1;
        add_once(types, of);
    }

    fn of_name(&self, name: &str) -> Option<Cow<'t, str>> {
        match &self.bound.get(name)?.0[..] {
            [of] => of.clone(),
            _ => None,
        }
    }

    fn of(&self, expression: &str) -> Option<Cow<'t, str>> {
        self.stated.of(expression, self.own, |name| self.of_name(name))
    }

    /// The type of what a chain begins with: `self.kit`, `stage.kit`, or `kit` alone.
    fn of_head(&self, head: &str, owner: Option<&str>, has_self: bool, stores: impl Fn(&str) -> bool) -> Option<Cow<'t, str>> {
        let first = owner.and_then(|owner| owner.split('.').next()).unwrap_or_default();
        // A field that another file declares has the type of the parameter that goes into it here.
        if owner == Some("self") && self.own.is_some_and(|own| self.stated.field(own, head).is_none()) && stores(head) {
            return self.of_name(head).filter(|of| !of.is_empty());
        }
        if first == "self" || self.of_name(first).is_some_and(|of| !of.is_empty()) {
            return self.of(&[owner?, ".", head].concat());
        }
        let own = self.of_name(head).filter(|of| !of.is_empty());
        // A local hides no field where there is no `self`: `fn new() -> Self` makes the values that go into the fields.
        if own.is_some() || (owner == Some("") && has_self && self.bound.get(head).is_some()) {
            return own;
        }
        self.stated.field(self.own?, head)
    }

    /// Binds each name of a pattern, and the one of `item` to its type.
    fn bind_all(&mut self, names: Vec<&'t str>, item: Option<(&str, Cow<'t, str>)>) {
        for name in names {
            let of = item.as_ref().filter(|(bound, _)| *bound == name).map(|(_, of)| of.clone());
            self.bind(name, of);
        }
    }

    /// `let club: Club = …`. Gives whether the segment is one.
    fn read_let(&mut self, text: &'t str) -> bool {
        if !text.starts_with("let") || js_regex!(r"^let\s+(?:Some|Ok|Err)\b").test(text) {
            return false;
        }
        let Some(told) = js_regex!(r"^let\s+(?:mut\s+)?([a-z_]\w*)\s*(?::\s*([^=]+?))?\s*=\s*([\s\S]*)$").exec(text, 0) else { return false };
        let of = told.get(2).map(Cow::Borrowed).or_else(|| self.of(told.get(3)?));
        self.bind(told.get(1).unwrap_or_default(), of);
        true
    }

    /// `if let Some(club) = found`, `while let Ok(club) = next()`, `let (a, b) = …`.
    fn read_pattern(&mut self, text: &'t str) {
        let Some(told) = js_regex!(r"^(?:let|if\s+let|while\s+let)\s+(.+?)\s*(?::[^=]+)?=\s*([\s\S]*)$").exec(text, 0) else { return };
        let pattern = told.get(1).unwrap_or_default();
        let held = js_regex!(r"^(?:Some|Ok)\(\s*(?:ref\s+|mut\s+)?&?([a-z_]\w*)\s*\)$").first_group(trim(pattern));
        let item = held.and_then(|name| Some((name, payload_of(&self.of(told.get(2)?)?)?)));
        self.bind_all(names_of(pattern), item);
    }

    fn read_loop(&mut self, text: &'t str) {
        let Some(told) = js_regex!(r"^for\s+(.+?)\s+in\s+([\s\S]+)$").exec(text, 0) else { return };
        let (pattern, source) = (trim(told.get(1).unwrap_or_default()), told.get(2).unwrap_or_default());
        let of = self.of(source).filter(|of| !of.is_empty());
        let pair = js_regex!(r"^\(\s*[^,()]+,\s*&?\s*(?:ref\s+|mut\s+)?([a-z_]\w*)\s*\)$").first_group(pattern);
        let one = js_regex!(r"^&?\s*(?:ref\s+|mut\s+)?([a-z_]\w*)$").first_group(pattern);
        let item = of.as_ref().and_then(|of| match yield_of(of)? {
            Yield::One(item) => Some((one?, item.to_owned().into())),
            Yield::Pair(item) => Some((pair?, item.to_owned().into())),
        });
        self.bind_all(names_of(pattern), item);
        // What the project declares can say of what type it is.
        if let (None, Some(name), Some(from)) = (of, one, one.and_then(|_| loop_source(source))) {
            let (sources, count) = self.elements.get_or_set(name, Default::default);
            *count += 1;
            add_once(sources, from);
        }
    }

    /// `Some(club) => …`, in the block of a `match` over a value of a known type.
    fn read_arms(&mut self, segment: &Segment<'t>, matched: Option<&(i32, Option<Cow<'t, str>>)>) {
        for name in
            js_regex!(r"(?:^|,|\})\s*(?:Some|Ok)\(\s*(?:ref\s+|mut\s+)?&?([a-z_]\w*)\s*\)\s*=>", "g").match_all(segment.text).filter_map(|arm| arm.get(1))
        {
            let of = matched.filter(|(depth, _)| *depth == segment.depth).and_then(|(_, of)| payload_of(of.as_deref()?));
            self.bind(name, of);
        }
    }

    /// `clubs.iter().map(|club| …)`, and all other closures: of their names nothing is known.
    fn read_closures(&mut self, text: &'t str) {
        if !text.contains('|') {
            return;
        }
        let mut read = LookupSet::new();
        for told in js_regex!(r"\.\s*([a-z_]\w*)\s*\(\s*(?:move\s*)?\|([^|]*)\|", "g").match_all(text) {
            let Some(params) = told.span(2) else { continue };
            read.insert(params.start - 1);
            let names = names_of(&text[params]);
            let of = told.get(1).filter(|member| takes_items(member)).and_then(|_| self.of(chain_before(text, told.start())?));
            let item = of.as_ref().and_then(|of| match (yield_of(of)?, &names[..]) {
                (Yield::One(item), [name]) | (Yield::Pair(item), [_, name]) => Some((*name, item.to_owned().into())),
                _ => None,
            });
            self.bind_all(names, item);
        }
        for told in js_regex!(r"(?<![|\w])\|([^|()]*)\|\s*(?:\{|[a-zA-Z_(&*!])", "g").match_all(text) {
            if !read.contains(&told.start()) {
                self.bind_all(names_of(told.get(1).unwrap_or_default()), None);
            }
        }
    }
}

fn payload_of<'t>(of: &str) -> Option<Cow<'t, str>> {
    payload(of).map(|item| item.to_owned().into())
}

/// Members of an iterator that give its items to a closure.
// port: src/extractors/plugins/rust/element-types.ts#CLOSURE_METHODS@6b8db3f3c662
fn takes_items(member: &str) -> bool {
    matches!(
        member,
        "map"
            | "for_each"
            | "filter"
            | "filter_map"
            | "flat_map"
            | "find"
            | "find_map"
            | "position"
            | "any"
            | "all"
            | "take_while"
            | "skip_while"
            | "inspect"
            | "max_by_key"
            | "min_by_key"
            | "partition"
            | "try_for_each"
            | "map_while"
            | "retain"
    )
}

/// Adds the types of the names that a body binds, and of the receivers of its calls. `plain` is the file as bodies are read.
/// What a call is made on is read of the text without comments and strings, where each column is as it was.
///
// port: src/extractors/plugins/rust/element-types.ts#addRustElementTypes@93256829f17d
pub fn add<'t>(function: &mut Function<'t>, forms: &'t Forms<'t>, plain: &Code<'t>, stated: &Stated<'t>, own: Option<&'t str>) {
    let row = function.line as usize - 1;
    let end = (function.end_line as usize).min(plain.count());
    let code = forms.rows(forms.code_text, row, end);
    let raw = &forms.raw[row.min(forms.count())..];
    add_types(function, raw, (plain.rows(row, end).0, code), stated, own);
    path_receivers::add(function, raw, code);
}

// port: src/extractors/plugins/rust/element-types.ts#addTypesOfValues@716f365e1123
fn add_types<'t>(function: &mut Function<'t>, raw: &[Line], (text, code): (&'t str, &str), stated: &Stated<'t>, own: Option<&'t str>) {
    if !js_regex!(r"\bfor\b|\|[^|]*\||\blet\b|\bmatch\b|\[|\.unwrap|\.lock").test(text) {
        return;
    }
    let mut names = Names { stated, own, bound: Ordered::default(), elements: Ordered::default() };
    for param in function.params.iter().filter(|param| param.of.as_deref().is_some_and(|of| !of.is_empty())) {
        // A name that stands nowhere in the body needs no type.
        if let Some(at) = text.find(&*param.name) {
            names.bind(&text[at..at + param.name.len()], param.of.clone());
        }
    }
    let mut matches: Vec<(i32, Option<Cow<'t, str>>)> = Vec::new();
    for segment in segments(text) {
        while matches.last().is_some_and(|(depth, _)| *depth > segment.depth) {
            matches.pop();
        }
        if !names.read_let(segment.text) {
            names.read_pattern(segment.text);
            names.read_loop(segment.text);
            if let Some(value) = js_regex!(r"^match\s+([\s\S]+)$").first_group(segment.text) {
                matches.push((segment.depth + 1, names.of(value)));
            }
        }
        if segment.text.contains("=>") {
            names.read_arms(&segment, matches.last());
        }
        names.read_closures(segment.text);
    }
    type_receivers(function, raw, code, js_regex!(r"\bself\b").test(text), &names);
    add_indexed_calls(function, raw, text, &names);
    add_locals(function, &names);
}

/// `club.kits().first().wash()`: the type of what the call is made on, where each part before it is known.
fn type_receivers<'t>(function: &mut Function<'t>, raw: &[Line], text: &str, has_self: bool, names: &Names<'t, '_>) {
    let first = function.line;
    let mut starts: Vec<usize> = Vec::new();
    let params: Vec<&str> = function.params.iter().map(|param| &*param.name).collect();
    for call in function.calls.iter_mut() {
        if !call.name.contains("()") || call.facts().receiver_type.as_deref().is_some_and(|of| !of.is_empty()) || call.facts().receiver_untyped {
            continue;
        }
        let parts: Vec<&str> = call.name.split('.').collect();
        let [head, steps @ .., _] = &parts[..] else { continue };
        if steps.is_empty() || !steps.iter().all(|step| js_regex!(r"^[a-z_]\w*\(\)$").test(*step)) {
            continue;
        }
        if starts.is_empty() {
            starts.extend(std::iter::once(0).chain(text.match_indices('\n').map(|(at, _)| at + 1)));
        }
        let row = (call.line - first) as usize;
        let owner = owner_before(text, starts[row] + byte_of(&raw[row], call.column as usize));
        let mut of = names.of_head(head, owner.as_deref(), has_self, |name| params.contains(&name) && stores(text, name));
        for step in steps {
            of = of.filter(|of| !of.is_empty()).and_then(|of| step_from(of, step.trim_end_matches("()")));
        }
        if let Some(class) = of.as_deref().and_then(class_of) {
            call.facts_mut().receiver_type = Some(class.to_owned().into());
        }
    }
}

/// Whether a body puts the value of a name into the field of that name: `self.kit = kit`.
fn stores(text: &str, name: &str) -> bool {
    let stored = js_regex!(r"(?<![\w.])self\s*\.\s*([a-z_]\w*)\s*=\s*([a-z_]\w*)\s*[;,}]", "g");
    stored.match_all(text).any(|found| found.get(1) == Some(name) && found.get(2) == Some(name))
}

/// The byte of a line that has a column.
fn byte_of(line: &Line, column: usize) -> usize {
    let mut left = column;
    let is_before = |c: &char| {
        let is_before = left > 0;
        left = left.saturating_sub(c.len_utf16());
        is_before
    };
    line.text.chars().take_while(is_before).map(char::len_utf8).sum()
}

/// `clubs[0].promote()` is a call on an item of `clubs`.
///
// port: src/extractors/plugins/rust/element-types.ts#addIndexedCalls@87b91529a778
fn add_indexed_calls<'t>(function: &mut Function<'t>, raw: &[Line], text: &str, names: &Names<'t, '_>) {
    for ((line, code), written) in (function.line..).zip(text.split('\n')).zip(raw).filter(|((_, code), _)| code.contains("].")) {
        for told in js_regex!(r"(?<![\w.)\]])((?:self\s*\.\s*)?[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\[", "g").match_all(code) {
            let Some(end) = closing_in_code(code, told.end() - 1) else { continue };
            let Some(member) = js_regex!(r"^\s*\.\s*([a-z_]\w*)\s*\(").first_group(&code[end + 1..]) else { continue };
            let Some(of) = names.of(&code[told.start()..=end]) else { continue };
            let Some(class) = class_of(&of) else { continue };
            let path = js_regex!(r"\s+", "g").replace(told.get(1).unwrap_or_default(), "");
            let name = [path.strip_prefix("self.").unwrap_or(&path), "[].", member].concat();
            if function.calls.iter().any(|call| call.line == line && call.name == name) {
                continue;
            }
            let mut call = Call::new(name, line, written.column(told.start()) as u32);
            call.facts_mut().receiver_type = Some(class.to_owned().into());
            call.facts_mut().receiver_is_element = true;
            function.calls.push(call);
        }
    }
}

fn add_locals<'t>(function: &mut Function<'t>, names: &Names<'t, '_>) {
    let is_param = |name: &str| function.params.iter().any(|param| param.name == name);
    let mut typed: LookupMap<&str, ()> = LookupMap::new();
    let mut added = Vec::new();
    for (name, (types, _)) in names.bound.rows() {
        let [Some(of)] = &types[..] else { continue };
        if let Some(class) = class_of(of).filter(|_| !is_param(name)) {
            typed.insert(name, ());
            added.push(Local { name: (*name).into(), of: class.to_owned().into(), ..Local::default() });
        }
    }
    // A name that was left as the result of a call has the type that is known now.
    let is_open = |local: &Local| local.from.as_deref().is_some_and(|from| !from.is_empty()) && local.of.is_empty();
    let mut locals = std::mem::take(&mut function.locals);
    locals.retain(|local| !(is_open(local) && typed.contains_key(&*local.name)));
    let known: LookupSet<String> = locals.iter().map(|local| local.name.to_string()).collect();
    locals.extend(added.into_iter().filter(|local| !known.contains(&*local.name)));
    for (name, (sources, count)) in names.elements.rows() {
        // Each time that it is bound, such a loop does it.
        let is_all = names.bound.get(name).is_some_and(|(_, bound)| bound == count);
        if !is_all || known.contains(*name) || typed.contains_key(name) || is_param(name) {
            continue;
        }
        locals.extend(sources.iter().map(|from| Local { name: (*name).into(), from: Some(from.clone().into()), is_element: true, ..Local::default() }));
    }
    function.locals = locals;
}

/// What a loop goes over, where that is a field or the result of a call: `&self.players`, `league.club(id).players()`.
///
// port: src/extractors/plugins/rust/element-types.ts#loopSourceText@7a8caf9701ff
fn loop_source(expression: &str) -> Option<String> {
    let text = trim(expression);
    let text = text.find('{').map_or(text, |block| trim_end(&text[..block]));
    let text = js_regex!(r"^(?:&\s*(?:mut\s+)?)+").strip_start(text);
    let text = trim([".iter()", ".iter_mut()", ".into_iter()"].iter().find_map(|end| text.strip_suffix(end)).unwrap_or(text));
    let head = js_regex!(r"^[A-Za-z_]\w*").exec(text, 0)?.end();
    if matches!(&text[..head], "vec" | "Vec" | "String" | "Some" | "None") || head == text.len() {
        return None;
    }
    let mut out = text[..head].to_owned();
    let mut rest = &text[head..];
    while !rest.is_empty() {
        let step = js_regex!(r"^\.([A-Za-z_]\w*)").exec(rest, 0)?.end();
        out.push_str(&rest[..step]);
        rest = &rest[step..];
        if rest.starts_with('(') {
            out.push_str("()");
            rest = &rest[closing(rest, 0, Hidden::NONE, "()")? + 1..];
        }
    }
    Some(out)
}

/// The receiver of the member whose `.` stands at `end`, from its head on.
///
// port: src/extractors/plugins/rust/element-types.ts#receiverChainBefore@4e4b729d55d6
fn chain_before(text: &str, end: usize) -> Option<&str> {
    let mut depth = 0;
    let begins = |(at, c): (usize, char)| {
        match c {
            ')' | ']' => depth += 1,
            '(' | '[' if depth == 0 => return Some(at + 1),
            '(' | '[' => depth -= 1,
            '=' | ',' | ';' | '{' | '}' if depth == 0 => return Some(at + 1),
            _ if depth == 0 && model::is_space(c) && js_regex!(r"^\s*(?:let|in|return|else|if|match|while)\b").test(&text[at..]) => {
                return Some(at + c.len_utf8());
            }
            _ => {}
        }
        None
    };
    let start = text[..end].char_indices().rev().find_map(begins).unwrap_or(0);
    let chain = trim(&text[start..end]);
    let lead = js_regex!(r"^(?:let\s+[\s\S]*?=|for\s+[\s\S]*?\bin\b|in\b|return\b|if\b|while\b|match\b)\s*").exec(chain, 0);
    let chain = lead.map_or(chain, |lead| trim_start(&chain[lead.end()..]));
    (!chain.is_empty()).then_some(chain)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::{record, with_forms};
    use crate::text::plain;
    use file_program::Param;

    fn stated() -> Stated<'static> {
        let mut stated = Stated::default();
        stated.fields.insert(("League", "clubs"), "Vec<Club>");
        stated.fields.insert(("League", "players"), "HashMap<u32, Arc<Player>>");
        stated
    }

    fn locals(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let mut function = Function::new("rank", 1, forms.count() as u32);
            function.params = vec![Param { name: "clubs".into(), of: Some("&[Club]".into()), ..Param::default() }];
            add(&mut function, forms, &plain(forms), &stated(), Some("League"));
            function.locals.iter().map(record).collect()
        })
    }

    #[test]
    fn a_body_falls_into_segments() {
        let told: Vec<_> = segments("fn a(b: [u8; 2]) { if c { d; } }").into_iter().map(|part| (part.text, part.depth)).collect();
        assert_eq!(told, [("fn a(b: [u8; 2])", 0), ("if c", 1), ("d", 2)]);
    }

    #[test]
    fn a_loop_gives_its_name_the_type_of_an_item() {
        assert_eq!(
            locals("for club in clubs {\n}\nfor (id, player) in &self.players {}"),
            [r#"{"name":"club","type":"Club"}"#, r#"{"name":"player","type":"Arc<Player>"}"#].map(|row| row.replace("Arc<Player>", "Player"))
        );
        assert_eq!(locals("for kit in league.kits(\"home\").iter() {}"), [r#"{"name":"kit","type":"","from":"league.kits()","element":true}"#]);
        assert!(locals("for kit in league.kits() {}\nlet kit = 1;").is_empty());
    }

    #[test]
    fn a_pattern_and_a_closure_take_a_value_out() {
        assert_eq!(locals("if let Some(first) = clubs.first() {}"), [r#"{"name":"first","type":"Club"}"#]);
        assert_eq!(locals("match self.clubs.last() { Some(last) => last.play(), None => {} }"), [r#"{"name":"last","type":"Club"}"#]);
        assert_eq!(locals("let a = clubs.iter().enumerate().map(|(i, club)| club.name());"), [r#"{"name":"club","type":"Club"}"#]);
        assert!(locals("clubs.iter().fold(0, |club, b| b)").is_empty());
        assert!(locals("clubs.iter().for_each(|club| club.play()); let club = |club| 1;").is_empty());
    }

    #[test]
    fn calls_on_items_have_a_type() {
        with_forms("fn rank() {\n  let a = \"é\", clubs[0].play(1);\n  self.clubs[a[1]].play();\n}", |forms| {
            let mut function = Function::new("rank", 1, 4);
            function.params = vec![Param { name: "clubs".into(), of: Some("Vec<Club>".into()), ..Param::default() }];
            function.calls.push(Call::new("clubs.first().unwrap().play", 2, 1));
            add(&mut function, forms, &plain(forms), &stated(), Some("League"));
            let calls: Vec<_> = function.calls.iter().map(|call| (&*call.name, call.line, call.column, call.receiver_type().unwrap_or(""))).collect();
            assert_eq!(calls, [("clubs.first().unwrap().play", 2, 1, "Club"), ("clubs[].play", 2, 15, "Club"), ("clubs[].play", 3, 2, "Club")]);
        });
    }

    #[test]
    fn a_call_behind_a_url_is_typed_by_its_name() {
        with_forms("fn rank() {\n  let a = clubs; kick(\"é://club\", clubs.first().unwrap().play()); }", |forms| {
            let mut function = Function::new("rank", 1, 2);
            function.params = vec![Param { name: "clubs".into(), of: Some("Vec<Club>".into()), ..Param::default() }];
            function.calls.push(Call::new("clubs.first().unwrap().play", 2, 34));
            add(&mut function, forms, &plain(forms), &stated(), Some("League"));
            assert_eq!(function.calls.iter().next().and_then(|call| call.receiver_type()), Some("Club"));
        });
    }

    #[test]
    fn a_field_of_another_file_has_the_type_of_the_parameter_put_into_it() {
        let of = |body: &str| {
            with_forms(&format!("fn sign(&mut self, star: Option<Player>) {{\n  {body}\n  self.star.as_ref().unwrap().play(); }}"), |forms| {
                let mut function = Function::new("sign", 1, 3);
                function.params = vec![Param { name: "star".into(), of: Some("Option<Player>".into()), ..Param::default() }];
                function.calls.push(Call::new("star.as_ref().unwrap().play", 3, 7));
                add(&mut function, forms, &plain(forms), &stated(), Some("League"));
                function.calls.iter().next().and_then(|call| call.receiver_type()).unwrap_or("").to_owned()
            })
        };
        assert_eq!([of("self.star = star;"), of("if signed { self.star = star }")], ["Player", "Player"]);
        assert_eq!([of(""), of("other.star = star;"), of("self.star = guest;"), of("// self.star = star;")], ["", "", "", ""]);
    }

    #[test]
    fn a_chain_is_read_back_to_its_head() {
        let before = |text: &str| chain_before(text, text.rfind('.').unwrap()).map(str::to_owned);
        assert_eq!(before("let a = b.c(d, e).map").as_deref(), Some("b.c(d, e)"));
        assert_eq!(before("load(club.iter().map").as_deref(), Some("club.iter()"));
        assert_eq!(before("for a in b.iter().map").as_deref(), Some("b.iter()"));
        assert_eq!(before("a, .map"), None);
    }
}
