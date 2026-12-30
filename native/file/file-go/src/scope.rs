//! What a value of a function's body is: a parameter, what a request says, a field of the receiver.

use std::borrow::Cow;
use std::cell::OnceCell;

use file_program::Origin;
use js_regex::{js_regex, units, JsRegex, Text as Searched};
use lookup::LookupMap;
use model::{is_space, is_word_byte, split_top_level, trim, trim_end, trim_start, Split};

use crate::fields::{bound_from, tags};
use crate::functions::GoFunction;
use crate::text::Text;

/// The request values that a framework puts into the fields of a parameter, which is a struct that is written out.
///
// port: src/extractors/plugins/go/arg-origins.ts#inlineBindings@4417ecbe79c6
type Bound<'t> = Vec<(String, Vec<(String, Origin<'t>)>)>;

/// The body of a function as values are followed in it.
pub struct Scope<'a, 't> {
    pub function: &'a GoFunction<'t>,
    pub receiver: Option<&'t str>,
    text: &'a Text<'t>,
    bound: Bound<'t>,
    pub body: &'t str,
    /// The place of the body among the cut lines.
    start: usize,
    /// The body with its strings blanked: a place in it is one of the body.
    pub code: String,
    /// The names that stand behind no point.
    names: LookupMap<&'t str, Name<'t>>,
    /// The lines that change a name in place (`page++`, `name += "a"`), by the name, and the lines of each `for`.
    changed: LookupMap<&'t str, Vec<usize>>,
    loops: Vec<(usize, usize)>,
    /// It makes conditions with xorm's builder.
    pub has_conditions: bool,
}

/// A name in a body: its places, and what is read of them once, however often a statement asks.
#[derive(Default)]
struct Name<'t> {
    places: Vec<usize>,
    given: OnceCell<Given<'t>>,
    /// Where the first write of it begins.
    written: OnceCell<Option<usize>>,
    /// Where the first write of each of its fields begins.
    written_fields: OnceCell<LookupMap<&'t str, usize>>,
}

/// The values that a body gives a name.
#[derive(Clone, Copy, Default)]
struct Given<'t> {
    count: usize,
    /// The first one and its line. It is empty where it cannot be read.
    value: &'t str,
    row: Option<usize>,
}

/// A value and what it was converted with.
pub type Found<'t> = (Origin<'t>, Option<Cow<'t, str>>);

/// Where the bracket ends that stands at a place. Which kinds of brackets lie between does not count.
///
// port: src/extractors/plugins/go/arg-origins.ts#closeAt@6f2ff3ac0ef7
pub fn close_at(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, open);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'"' | b'`' => at = string_end(bytes, at),
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            _ => {}
        }
        at += 1;
    }
    None
}

/// Where the string ends that begins at a place.
fn string_end(bytes: &[u8], open: usize) -> usize {
    let quote = bytes[open];
    let mut at = open + 1;
    while at < bytes.len() && bytes[at] != quote {
        at += if quote == b'"' && bytes[at] == b'\\' { 2 } else { 1 };
    }
    at
}

/// The entries of a list between brackets.
///
// port: src/extractors/plugins/go/arg-origins.ts#splitGoArgs@3028a2d66759
pub fn split_args(text: &str) -> Vec<&str> {
    split_top_level(text, Split { quotes: "\"`", escapes: "\"", trim: true, ..Split::default() })
}

/// The text of a string literal.
///
// port: src/extractors/plugins/go/arg-origins.ts#STRING_LIT@fd8b6f887fc4
pub fn string_literal(text: &str) -> Option<&str> {
    if !text.starts_with(['"', '`']) {
        return None;
    }
    let found = js_regex!(r#"^"((?:[^"\\]|\\.)*)"$|^`([^`]*)`$"#).exec(text, 0)?;
    found.get(1).or_else(|| found.get(2))
}

// port: src/extractors/plugins/go/arg-origins.ts#IDENT@a28d3435364c
pub fn is_name(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(is_word_byte) && !text.as_bytes()[0].is_ascii_digit()
}

/// A value without the conversion around it, and that: `strconv.Atoi(id)`, `[]int64{id}`.
///
// port: src/extractors/plugins/go/arg-origins.ts#unwrap@952e5554b74c
// port: src/extractors/plugins/go/arg-origins.ts#ONE_SLICE@e2e5c18bdac8
// port: src/extractors/plugins/go/arg-origins.ts#CONVERSION@7d24db1ffcf3
fn unwrapped<'x>(value: &'x str) -> (&'x str, Option<Cow<'x, str>>) {
    if let Some(slice) = value.starts_with("[]").then(|| js_regex!(r"^\[\](\*?[\w.]+)\s*\{\s*([^{},]+?)\s*,?\s*\}$").exec(value, 0)).flatten() {
        return (slice.get(2).unwrap_or_default(), slice.get(1).map(|of| Cow::Owned(["[]", of].concat())));
    }
    if !value.ends_with(')') {
        return (value, None);
    }
    let conversion =
        js_regex!(r"^(strconv\.(?:ParseInt|ParseUint|Atoi|ParseBool|ParseFloat)|uuid\.(?:Parse|MustParse)|int64|int|string)\(\s*").first_group(value);
    let Some(by) = conversion.filter(|by| close_at(value, by.len()) == Some(value.len() - 1)) else { return (value, None) };
    match split_args(&value[by.len() + 1..value.len() - 1]).first() {
        Some(first) if !first.is_empty() => (first, Some(Cow::Borrowed(by))),
        _ => (value, None),
    }
}

/// The part of a request that a value reads: `c.Param("club")`, `r.URL.Query().Get("season")`.
///
// port: src/extractors/plugins/go/arg-origins.ts#ROUTE_READS@b2596c6661de
// port: src/extractors/plugins/go/arg-origins.ts#QUERY_READS@4f26e719a3a9
fn request_read<'x>(value: &'x str) -> Option<Origin<'x>> {
    if !value.contains('"') || !value.ends_with([')', ']']) {
        return None;
    }
    let of_route = [
        js_regex!(r#"^\w+\.(?:Param|PathParam|PathParamInt64|PathParamInt|PathValue|Params)\(\s*"(:?[\w-]+)"\s*\)$"#),
        js_regex!(r#"^\w+\.Params\.ByName\(\s*"([\w-]+)"\s*\)$"#),
        js_regex!(r#"^chi\.URLParam\(\s*\w+\s*,\s*"([\w-]+)"\s*\)$"#),
        js_regex!(r#"^mux\.Vars\(\s*\w+\s*\)\[\s*"([\w-]+)"\s*\]$"#),
    ];
    let of_query = [
        js_regex!(r#"^\w+\.(?:Query|DefaultQuery|QueryParam|FormValue|FormString|FormInt64|FormInt|FormTrim|FormBool)\(\s*"([\w-]+)"\s*(?:,[^)]*)?\)$"#),
        js_regex!(r#"^\w+\.URL\.Query\(\)\.Get\(\s*"([\w-]+)"\s*\)$"#),
    ];
    let of = |kind, name: &'x str| Origin { kind, name: Some(name.into()), ..Origin::default() };
    let route = of_route.iter().find_map(|read| read.first_group(value)).map(|name| of("route-param", name.strip_prefix(':').unwrap_or(name)));
    route.or_else(|| of_query.iter().find_map(|read| read.first_group(value)).map(|name| of("query-param", name)))
}

/// A text with its strings and characters blanked, each byte of them, and with its line feeds.
///
// port: src/extractors/plugins/go/arg-origins.ts#scopesOf@80775e0dd57f
fn blanked(text: &str) -> String {
    let mut out = text.as_bytes().to_vec();
    let searched = Searched::new(text);
    let bytes = text.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        let end = match bytes[at] {
            b'"' => {
                let mut end = at + 1;
                while end < bytes.len() && bytes[end] != b'"' && bytes[end] != b'\n' {
                    end += if bytes[end] == b'\\' && bytes.get(end + 1) != Some(&b'\n') { 2 } else { 1 };
                }
                Some(end).filter(|end| bytes.get(*end) == Some(&b'"'))
            }
            b'`' => bytes[at + 1..].iter().position(|byte| *byte == b'`').map(|end| at + 1 + end),
            // A character of two UTF-16 units is none to the TypeScript.
            b'\'' => built!(JsRegex::new(r"'(?:[^'\\\n]|\\[^\n][^'\n]{0,9})'", "y"))
                .exec(searched, at)
                .map(|found| found.end() - 1)
                .filter(|end| bytes[at + 1] == b'\\' || units(&text[at + 1..*end]) == 1),
            _ => None,
        };
        if let Some(end) = end {
            out[at + 1..end].iter_mut().filter(|byte| **byte != b'\n').for_each(|byte| *byte = b' ');
            at = end;
        }
        at += 1;
    }
    String::from_utf8(out).expect("whole characters are blanked")
}

/// Whether an assignment can begin behind what stands before a place, and where: at the start, or behind one of `;{(` or white
/// space.
fn begins_at(code: &str, at: usize) -> Option<usize> {
    let Some(before) = code[..at].chars().next_back() else { return Some(0) };
    (matches!(before, ';' | '{' | '(') || is_space(before)).then(|| at - before.len_utf8())
}

/// Where a write begins whose names have the one at a place among them: `(?:^|[^\w.])(?:[\w_]+\s*,\s*)*\*?`.
fn write_begins(code: &str, at: usize) -> Option<usize> {
    let boundary = |at: usize| match code[..at].chars().next_back() {
        None => Some(0),
        Some(before) => (!model::is_word(before) && before != '.').then(|| at - before.len_utf8()),
    };
    let own = boundary(at);
    let mut from = if code[..at].ends_with('*') { at - 1 } else { at };
    let mut first = boundary(from).or(own);
    while let Some(before) = trim_end(&code[..from]).strip_suffix(',').map(trim_end) {
        let word = before.bytes().rev().take_while(|byte| is_word_byte(*byte)).count();
        if word == 0 {
            break;
        }
        from = before.len() - word;
        first = boundary(from).or(first);
    }
    first
}

/// An operator that gives the names before it a value, with the names behind a comma: `, err :=`.
///
// port: src/extractors/plugins/go/arg-origins.ts#writes@55206b63f68f
fn gives(code: Searched, at: usize) -> bool {
    trim_start(&code.as_str()[at..]).starts_with([',', ':', '=']) && built!(JsRegex::new(r"\s*(?:,\s*[\w_]+\s*)*(?::=|=(?!=))", "y")).exec(code, at).is_some()
}

/// Where the operator ends that writes a field, which stands behind its name: `, b.Name = `, `++`, `+= `.
fn field_written(code: Searched, at: usize) -> Option<usize> {
    // port: src/extractors/plugins/go/assign-op.ts#ASSIGN_OP@8d800cba8539
    built!(JsRegex::new(&[r"\s*(?:,\s*[\w_.]+\s*)*(?:", crate::member_effects::BINARY_OP, r"?:?=(?!=)|\+\+|--)"].concat(), "y"))
        .exec(code, at)
        .map(|found| found.end())
}

/// The parameters and the bodies of the function literals in a code.
///
// port: src/extractors/plugins/go/arg-origins.ts#literalsWithParams@3a662376819f
fn literals(code: &str) -> Vec<(usize, usize, Vec<&str>)> {
    let all = js_regex!(r"\bfunc\s*\(([^(){}]+)\)[^{}\n]*\{", "g").match_all(code);
    let told = all.filter_map(|found| {
        let open = found.end() - 1;
        let names = found.get(1).unwrap_or_default().split(',').map(|param| trim(param).split(is_space).next().unwrap_or_default());
        Some((open, close_at(code, open)?, names.collect()))
    });
    told.collect()
}

/// The first and the last place of each `for` block of a code. A group in its head closes before its own does.
///
// port: src/extractors/plugins/go/arg-origins.ts#loopsOf@0c90b244acc9
fn loops(code: &str) -> Vec<(usize, usize)> {
    let end_of = |at: usize| {
        let mut at = at + 3;
        while at < code.len() {
            let byte = code.as_bytes()[at];
            if byte == b'{' || byte == b'(' {
                let end = close_at(code, at)?;
                if byte == b'{' && js_regex!(r"^[^\S\n]*(?:\n|$|[;})])").test(model::cut_text(&code[end + 1..], 80 - 1)) {
                    return Some(end);
                }
                at = end;
            }
            at += 1;
        }
        None
    };
    js_regex!(r"(?<![\w.])for\b", "g").match_all(code).filter_map(|found| Some((found.start(), end_of(found.start())?))).collect()
}

impl<'a, 't> Scope<'a, 't> {
    pub fn new(text: &'a Text<'t>, function: &'a GoFunction<'t>) -> Self {
        let (body, start) = text.cut(function.start + 1, function.end + 1);
        let code = blanked(body);
        let receiver = if function.is_method { js_regex!(r"^func\s*\(\s*([A-Za-z_]\w*)\s+").first_group(text.raw(function.start)) } else { None };
        let mut scope = Scope {
            function,
            receiver: receiver.filter(|name| *name != "_"),
            text,
            bound: bound(&function.param_text),
            body,
            start,
            code,
            names: LookupMap::new(),
            changed: LookupMap::new(),
            loops: Vec::new(),
            has_conditions: body.contains("builder."),
        };
        scope.read_names();
        scope
    }

    /// Notes the places of all names, and those that are changed in place.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#changedNames@c029e398826b
    // port: src/extractors/plugins/go/arg-origins.ts#CHANGED_IN_PLACE@91d7fc63f711
    fn read_names(&mut self) {
        let searched = Searched::new(&self.code);
        let bytes = self.code.as_bytes();
        let mut changes = Vec::new();
        let mut at = 0;
        while at < bytes.len() {
            if !is_word_byte(bytes[at]) {
                at += 1;
                continue;
            }
            let end = at + bytes[at..].iter().take_while(|byte| is_word_byte(**byte)).count();
            let is_member = at > 0 && bytes[at - 1] == b'.';
            if !bytes[at].is_ascii_digit() && !is_member {
                let name = &self.body[at..end];
                self.names.entry(name).or_default().places.push(at);
                let next = trim_start(&self.code[end..]);
                let is_changed = next.starts_with(['<', '>', '&', '+', '-', '*', '/', '%', '|', '^'])
                    && built!(JsRegex::new(&[r"(?:", crate::member_effects::BINARY_OP, r"=|\+\+|--)"].concat(), "y"))
                        .exec(searched, self.code.len() - next.len())
                        .is_some();
                if is_changed {
                    changes.push((name, at));
                }
            }
            at = end;
        }
        if changes.is_empty() {
            return;
        }
        let literals = literals(&self.code);
        for (name, at) in changes {
            // The parameter of a function literal is another variable.
            if !literals.iter().any(|(open, close, names)| at > *open && at < *close && names.contains(&name)) {
                let row = self.row_of(at);
                self.changed.entry(name).or_default().push(row);
            }
        }
        self.loops = loops(&self.code).into_iter().map(|(from, to)| (self.row_of(from), self.row_of(to))).collect();
    }

    /// The line of a place of the body, from 0.
    // port: src/extractors/plugins/go/arg-origins.ts#lineOf@f5d8d6c8e1e6
    pub fn row_of(&self, at: usize) -> usize {
        self.text.cut_row(self.start + at)
    }

    pub fn param(&self, name: &str) -> Option<usize> {
        self.function.params.iter().position(|param| param == name)
    }

    fn places_of(&self, name: &str) -> &[usize] {
        self.names.get(name).map_or(&[], |name| &name.places)
    }

    // port: src/extractors/plugins/go/arg-origins.ts#assignmentsOf@3f1fa6756a96
    // port: src/extractors/plugins/go/arg-origins.ts#scanAssignments@74456792cf5d
    fn given(&self, name: &str) -> Given<'t> {
        self.names.get(name).map(|of| *of.given.get_or_init(|| self.read_given(name))).unwrap_or_default()
    }

    fn read_given(&self, name: &str) -> Given<'t> {
        let mut all = Given::default();
        let code: &str = &self.code;
        let searched = Searched::new(code);
        let mut from = 0;
        for at in self.places_of(name) {
            let end = at + name.len();
            if begins_at(code, *at).is_none_or(|begin| begin < from) || !gives(searched, end) {
                continue;
            }
            let Some(value) = built!(JsRegex::new(r"\s*(?:,\s*[\w_]+\s*)*(?::=|=(?!=))\s*([^\n;]+)", "y")).exec(searched, end) else { continue };
            from = value.end();
            all.count += 1;
            if all.row.is_none() {
                let span = value.span(1).unwrap_or(from..from);
                all.row = Some(self.row_of(span.start));
                let value = trim(&self.body[span]);
                all.value = value.strip_suffix('{').map_or(value, trim_end);
            }
        }
        // `_, club = f()`: which of the values it gets is not read.
        from = 0;
        for at in self.places_of(name) {
            let Some(before) = trim_end(&code[..*at]).strip_suffix(',').map(trim_end) else { continue };
            let word = before.bytes().rev().take_while(|byte| is_word_byte(*byte)).count();
            let begin = before.len() - word;
            if word == 0 || begin < from {
                continue;
            }
            if let Some(found) = built!(JsRegex::new(r"\s*(?::=|=(?!=))", "y")).exec(searched, at + name.len()) {
                from = found.end();
                all.count += 1;
                all.row = all.row.or_else(|| Some(self.row_of(begin)));
            }
        }
        all
    }

    /// The name whose value a name holds a copy of, which it is given once: `club = *c`.
    pub fn copied(&self, name: &str) -> Option<&'t str> {
        let given = self.given(name);
        if given.count == 1 {
            js_regex!(r"^\*?([A-Za-z_]\w*)$").first_group(given.value)
        } else {
            None
        }
    }

    /// Whether the body changes a name in place before a line, or in a loop around it. A loop that gives the name its value
    /// anew (`given`) brings no change back.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#changedInPlace@623fdffbb918
    pub fn is_changed(&self, name: &str, row: Option<usize>, given: Option<usize>) -> bool {
        let Some(rows) = self.changed.get(name) else { return false };
        let Some(row) = row else { return true };
        rows[0] < row
            || self.loops.iter().any(|(first, last)| {
                (*first..=*last).contains(&row) && !given.is_some_and(|given| given > *first && given <= *last) && rows.iter().any(|at| at <= last)
            })
    }

    /// Whether the body writes a name, or a field of it, before a line, or anywhere where none is given.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#writes@55206b63f68f
    // port: src/extractors/plugins/go/arg-origins.ts#firstWrite@204b7ea463a3
    pub fn writes(&self, name: &str, field: Option<&str>, row: Option<usize>) -> bool {
        let Some(of) = self.names.get(name) else { return false };
        let is_before = |begin: usize| row.is_none_or(|row| self.row_of(begin) < row);
        let whole = of.written.get_or_init(|| {
            let code = Searched::new(&self.code);
            of.places.iter().find_map(|at| write_begins(&self.code, *at).filter(|_| gives(code, at + name.len())))
        });
        if whole.is_some_and(is_before) || self.is_changed(name, row, None) {
            return true;
        }
        let Some(field) = field else { return false };
        let written = of.written_fields.get_or_init(|| {
            let (mut all, code) = (LookupMap::new(), Searched::new(&self.code));
            for (begin, member, end) in self.members_of(name) {
                if !all.contains_key(member) && field_written(code, end).is_some() {
                    all.insert(member, begin);
                }
            }
            all
        });
        written.get(field).is_some_and(|begin| is_before(*begin))
    }

    /// The members of a name in the body, each with the place before the name and the one behind the member.
    fn members_of<'s>(&'s self, name: &'s str) -> impl Iterator<Item = (usize, &'t str, usize)> + 's {
        self.places_of(name).iter().filter_map(move |at| {
            let from = at + name.len() + 1;
            let rest = self.code.get(from - 1..)?.strip_prefix('.')?;
            let end = from + rest.bytes().take_while(|byte| is_word_byte(*byte)).count();
            let begin = self.code[..*at].chars().next_back().map_or(0, |before| at - before.len_utf8());
            Some((begin, &self.body[from..end], end))
        })
    }

    /// The fields of a name that the body writes before a line, each once.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#fieldWrites@8e853e2ed0bf
    pub fn written_fields(&self, name: &str, row: usize) -> Vec<&'t str> {
        let (mut all, mut from) = (Vec::new(), 0);
        let code = Searched::new(&self.code);
        for (begin, field, end) in self.members_of(name) {
            if begin < from || !field.starts_with(|c: char| c.is_ascii_uppercase()) {
                continue;
            }
            let Some(end) = field_written(code, end) else { continue };
            from = end;
            if self.row_of(begin) < row && !all.contains(&field) {
                all.push(field);
            }
        }
        all
    }

    /// The whole values, which may have several lines, that a name is given before a line.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#valuesBefore@f91a2699edf7
    pub fn values_before(&self, name: &str, row: usize) -> Vec<&'t str> {
        let (mut all, mut from) = (Vec::new(), 0);
        let code: &str = &self.code;
        let searched = Searched::new(code);
        for at in self.places_of(name) {
            let end = at + name.len();
            // `var club Club = `, or the name alone.
            let before = trim_end(&code[..*at]);
            let of_var = before.strip_suffix("var").filter(|before| before.len() + 3 < *at && begins_at(code, before.len()).is_some_and(|begin| begin >= from));
            let stated = of_var.and_then(|_| built!(JsRegex::new(r"\s+[^=\n;]*?(?::=|=(?!=))\s*", "y")).exec(searched, end));
            let found = stated.or_else(|| {
                begins_at(code, *at).filter(|begin| *begin >= from)?;
                built!(JsRegex::new(r"\s*(?::=|=(?!=))\s*", "y")).exec(searched, end)
            });
            if let Some(found) = found {
                from = found.end();
                if self.row_of(from) < row {
                    all.push(value_at(self.body, from));
                }
            }
        }
        all
    }

    /// Where a value comes from that is used on a line. `read` is the line that reads it, which is an earlier one for what a
    /// name was given.
    ///
    // port: src/extractors/plugins/go/arg-origins.ts#goValueOrigin@fef2081f8c3e
    pub fn origin(&self, value: &'t str, row: usize) -> Option<Found<'t>> {
        self.origin_within(value, 0, row, row)
    }

    fn origin_within(&self, value: &'t str, depth: usize, row: usize, read: usize) -> Option<Found<'t>> {
        let value = trim(value);
        let (value, transform) = unwrapped(value.strip_prefix('&').unwrap_or(value));
        if let Some(text) = string_literal(value) {
            return Some((Origin { kind: "literal", value: Some(text.into()), ..Origin::default() }, None));
        }
        if let Some(read) = request_read(value) {
            return Some((read, transform));
        }
        if let Some(member) = js_regex!(r"^([A-Za-z_]\w*)\.([A-Z]\w*)$").exec(value, 0) {
            let (base, field) = (member.get(1)?, member.get(2)?);
            if self.writes(base, Some(field), Some(row)) {
                return None;
            }
            if Some(base) == self.receiver {
                return Some((Origin { kind: "receiver-field", name: Some(field.into()), ..Origin::default() }, transform));
            }
            let fields = self.bound.iter().rev().find(|(name, _)| name == base).map(|(_, fields)| fields);
            if let Some((_, request)) = fields.and_then(|fields| fields.iter().rev().find(|(name, _)| name == field)) {
                return Some((request.clone(), transform));
            }
            let index = Some(self.param(base)? as u32);
            return Some((Origin { kind: "param-field", name: Some(base.into()), index, member: Some(field.into()), value: None }, transform));
        }
        if !is_name(value) {
            return None;
        }
        if Some(value) == self.receiver {
            let is_same = transform.is_none() && !self.writes(value, None, Some(row));
            return is_same.then(|| (Origin { kind: "receiver", ..Origin::default() }, None));
        }
        let given = self.given(value);
        if self.is_changed(value, Some(read), given.row) {
            return None;
        }
        if let Some(index) = self.param(value) {
            return (given.count == 0).then(|| (Origin { kind: "param", name: Some(value.into()), index: Some(index as u32), ..Origin::default() }, transform));
        }
        // A name that is given one value, which is one of those.
        if depth >= 2 || given.count != 1 || given.value.is_empty() {
            return None;
        }
        let (origin, inner) = self.origin_within(given.value, depth + 1, row, given.row?)?;
        (origin.kind != "literal").then(|| (origin, inner.or(transform)))
    }
}

/// The value that begins at a place: up to a line feed or a `;` outside of brackets and strings.
///
// port: src/extractors/plugins/go/arg-origins.ts#exprAt@9ae36f32a867
fn value_at(text: &str, from: usize) -> &str {
    let bytes = text.as_bytes();
    let (mut depth, mut at) = (0, from);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'"' | b'`' => at = string_end(bytes, at),
            b'(' | b'{' | b'[' => depth += 1,
            b')' | b'}' | b']' => {
                depth -= 1;
                if depth < 0 {
                    break;
                }
            }
            b'\n' | b';' if depth == 0 => break,
            _ => {}
        }
        at += 1;
    }
    trim(&text[from..at.min(text.len())])
}

fn bound<'t>(params: &str) -> Bound<'t> {
    if !params.contains("struct") || !js_regex!(r"\bstruct\s*\{").test(params) {
        return Vec::new();
    }
    let mut all = Vec::new();
    for param in split_args(params) {
        let Some(found) = js_regex!(r"^([A-Za-z_]\w*)\s+\*?struct\s*\{([\s\S]*)\}$").exec(param, 0) else { continue };
        let mut fields = Vec::new();
        for member in found.get(2).unwrap_or_default().split(['\n', ';']) {
            let name = js_regex!(r"^\s*([A-Z]\w*)\s+\S").first_group(member);
            let of_tag = name.and_then(|_| tags(trim(member))).and_then(|(tags, _)| bound_from(&tags).map(|(kind, name)| (kind, name.into_owned())));
            if let Some((name, (kind, of))) = name.zip(of_tag) {
                fields.push((name.to_string(), Origin { kind, name: Some(of.into()), ..Origin::default() }));
            }
        }
        if !fields.is_empty() {
            all.push((found.get(1).unwrap_or_default().to_string(), fields));
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::functions::functions;
    use crate::testkit::with_text;

    /// What the values `ask` are on the last line of the first function.
    fn origins(source: &'static str, ask: &[&'static str]) -> Vec<String> {
        with_text(source, |text| {
            let all = functions(text.forms);
            let scope = Scope::new(text, &all[0]);
            let tell = |value: &&'static str| {
                scope.origin(value, all[0].end).map_or("-".into(), |(origin, by)| {
                    let index = origin.index.map(|index| index.to_string());
                    [
                        origin.kind,
                        origin.name.as_deref().unwrap_or(""),
                        index.as_deref().unwrap_or(""),
                        origin.member.as_deref().unwrap_or(""),
                        origin.value.as_deref().unwrap_or(""),
                        by.as_deref().unwrap_or(""),
                    ]
                    .into_iter()
                    .filter(|part| !part.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ")
                })
            };
            ask.iter().map(tell).collect()
        })
    }

    #[test]
    fn a_value_has_an_origin() {
        let source = "func (c *Club) Kick(id, _ int, in *Match) {\n\ta := c.Param(\"id\")\n\tb, err := strconv.Atoi(id)\n\td := 1\n\td = 2\n\te := []int{id}\n\tf := e\n\tg := f\n\th := g\n}";
        let asked = origins(
            source,
            &[
                "id",
                "&in.ID",
                "c",
                "c.Name",
                "in.id",
                "\"a\\\"b\"",
                "a",
                "b",
                "err",
                "d",
                "f",
                "g",
                "h",
                "int64(id)",
                "strconv.Itoa(id)",
                "mux.Vars(r)[\"club\"]",
                "r.URL.Query().Get(\"q\")",
                "c.Param(\":club\")",
                "x.Y",
                "[]int64{ in.ID, }",
            ],
        );
        let told = [
            "param id 0",
            "param-field in 2 ID",
            "receiver",
            "receiver-field Name",
            "-",
            "literal a\\\"b",
            "route-param id",
            "param id 0 strconv.Atoi",
            "-",
            "-",
            "param id 0 []int",
            "-",
            "-",
            "param id 0 int64",
            "-",
            "route-param club",
            "query-param q",
            "route-param club",
            "-",
            "param-field in 2 ID []int64",
        ];
        assert_eq!(asked, told);
    }

    #[test]
    fn a_value_that_is_written_first_has_none() {
        let source = "func (c *Club) Kick(id, n int, in *Match) {\n\tc.ID = 0\n\tx, c.Name, in.A = 1, 2, 3\n\t*in, err = load(\"id = ?\")\n\tid += 1\n\tfor i := range n {\n\t\tuse(n)\n\t}\n}";
        assert_eq!(origins(source, &["c.ID", "c.Name", "c.City", "in.B", "id", "n"]), ["-", "-", "receiver-field City", "-", "-", "param n 1"]);
        // A loop brings a change back, and a function literal has parameters of its own.
        let looped = "func Kick(id, n int) {\n\tgo func(n int) { n++ }(1)\n\tfor {\n\t\tuse(id)\n\t\tid++ }\n}";
        with_text(looped, |text| {
            let all = functions(text.forms);
            let scope = Scope::new(text, &all[0]);
            assert_eq!([2, 3, 4].map(|row| scope.is_changed("id", Some(row), None)), [true, true, true]);
            assert_eq!([1, 5].map(|row| scope.is_changed("id", Some(row), None)), [false, true]);
            assert!(!scope.is_changed("id", Some(3), Some(3)) && !scope.is_changed("n", None, None) && scope.is_changed("id", None, None));
        });
    }

    #[test]
    fn the_fields_of_a_written_struct_are_of_the_request() {
        let source = "func Kick(ctx context.Context, in *struct{ ClubID int64 `path:\"club\"`; Q string `query:\"q\"`\n A int }) {\n\tuse(in.ClubID)\n}";
        assert_eq!(origins(source, &["in.ClubID", "in.Q", "in.A"]), ["route-param club", "query-param q", "param-field in 1 A"]);
    }

    #[test]
    fn a_name_has_values() {
        let source = "func Kick() {\n\tvar a Club = Club{\n\t\tID: 1,\n\t}\n\ta = b; c := (a = d)\n\ta.B, a.C = 1, 2\n\ta.D++\n\ta == e\n}";
        with_text(source, |text| {
            let all = functions(text.forms);
            let scope = Scope::new(text, &all[0]);
            assert_eq!(scope.values_before("a", 8), ["Club{\n\t\tID: 1,\n\t}", "b", "d"]);
            assert_eq!((scope.values_before("a", 4).len(), scope.written_fields("a", 8), scope.written_fields("a", 6)), (1, vec!["B", "D"], vec!["B"]));
        });
    }
}
