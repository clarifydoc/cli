//! What a source itself gives a name, read off its text with the strings, the comments, the templates and the brackets told
//! apart: every assignment, default, property and function of that name. No scopes count: a reader asks whether the name may
//! hold one of those, and takes any of them as a yes.

use std::cell::OnceCell;

use js_regex::js_regex;
use lookup::LookupMap;
use model::{is_space, is_word_byte, trim_end};

use crate::literal_spans::{Part, TemplateSpans};

/// What stands where a name gets a value.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum ValueKind {
    /// A declaration or a method, or a value that is a function.
    Function,
    /// `get club()`.
    Getter,
    /// `club: value` in an object, or a type written there.
    Property,
    /// Any other value: assigned, a default, an item that is pushed.
    Value,
}

/// A place that gives a name a value.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OwnValue {
    pub kind: ValueKind,
    /// Written through its owner: `parts.order = …`.
    pub is_dotted: bool,
    /// The value, or the parameters and the body of the function.
    pub from: usize,
    pub to: usize,
}

/// A name that an expression reads.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NameRead<'t> {
    pub name: &'t str,
    /// Read off something: `input.order`.
    pub is_member: bool,
    /// Read off `this`.
    pub is_own: bool,
    /// Something is read off it in turn (`rows[0]`, `row.id`), so it names data and no function.
    pub is_opened: bool,
}

/// The places that give a name a value.
#[derive(Default)]
struct Given {
    /// Where the name begins, or the pattern that it stands in, and the character that gives the value.
    places: Vec<(usize, usize)>,
    values: OnceCell<Vec<OwnValue>>,
}

pub struct OwnNames<'t> {
    source: &'t str,
    spans: &'t TemplateSpans,
    closer_of: LookupMap<usize, usize>,
    /// Where the run of text ends that a template begins with, by its quote. The last run of it, where it has several.
    template_end: LookupMap<usize, usize>,
    given: LookupMap<&'t str, Given>,
}

/// How far a list of type arguments is read for its end. A group in brackets is one step.
///
// port: src/extractors/plugins/javascript/own-names.ts#MAX_TYPE_ARGUMENT_STEPS@81afd4ea827c
const MAX_TYPE_ARGUMENT_STEPS: usize = 1_000;

/// How far a value is read for its end, in characters of its own code. A group in brackets, a string and a template are one step.
///
// port: src/extractors/plugins/javascript/own-names.ts#MAX_VALUE_STEPS@d05f81b5d77d
const MAX_VALUE_STEPS: usize = 1_000;

/// Whether a name after this character is an operand: `cond ? club : other`.
///
// port: src/extractors/plugins/javascript/own-names.ts#OPERAND_BEFORE@782935021c6c
fn is_before_operand(byte: u8) -> bool {
    b"?:&|+-*/%!<>=".contains(&byte)
}

// port: src/extractors/plugins/javascript/own-names.ts#OPERAND_WORDS@c1184fbf84eb
fn is_operand_word(word: &str) -> bool {
    matches!(word, "await" | "case" | "new" | "typeof" | "void" | "return" | "delete" | "in" | "of" | "instanceof")
}

fn is_word(byte: u8) -> bool {
    is_word_byte(byte) || byte == b'$'
}

/// The names of a source.
///
// port: src/extractors/plugins/javascript/own-names.ts#readOwnNames@51dc92fe8f43
// port: src/extractors/plugins/javascript/own-names.ts#GIVEN@e41296515135
// port: src/extractors/plugins/javascript/own-names.ts#GIVEN_PARTS@09eafc9c58a4
pub fn read_own_names<'t>(source: &'t str, spans: &'t TemplateSpans) -> OwnNames<'t> {
    let mut closer_of = LookupMap::new();
    for (close, _) in source.bytes().enumerate().filter(|(_, byte)| b")]}".contains(byte)) {
        if let Some(open) = spans.opener_of.get(&close) {
            closer_of.insert(*open, close);
        }
    }
    let mut template_end = LookupMap::new();
    for run in &spans.texts {
        template_end.insert(run.open, run.to);
    }
    let mut names = OwnNames { source, spans, closer_of, template_end, given: LookupMap::new() };
    let is_code = |found: &js_regex::Match| spans.kinds[found.start()] == Part::Code;
    // Before `=`, `:`, a list of parameters, type arguments or `.push(`.
    let given = js_regex!(r"(?<![\w$])([A-Za-z_$][\w$]*)\s*(?:[?!]\s*)?(?=[:<(]|=(?![=>])|(?:\+|\|\||&&|\?\?)=|\.(?:push|unshift)\s*\()", "g");
    for found in given.match_all(source).filter(is_code) {
        names.give(found.get(1).unwrap_or_default(), found.start(), found.end());
    }
    // The end of what may be a pattern (`const { order } =`) or an element (`parts["order"] =`).
    for found in js_regex!(r"[}\]]\s*=(?![=>])", "g").match_all(source).filter(is_code) {
        let Some(&open) = spans.opener_of.get(&found.start()) else { continue };
        let by = found.end() - 1;
        let owner = if names.byte(open) == b'[' { names.word_before(open) } else { "" };
        if !owner.is_empty() {
            names.give(owner, open - owner.len(), by);
            continue;
        }
        for name in js_regex!(r"([\w$]+)\s*(:?)", "g").match_all(&source[open..found.start()]).filter(|name| name.get(2) == Some("")) {
            names.give(name.get(1).unwrap_or_default(), open, by);
        }
    }
    names
}

impl<'t> OwnNames<'t> {
    /// Every value that the source gives a name.
    pub fn values_of(&self, name: &str) -> &[OwnValue] {
        let Some(given) = self.given.get(name) else { return &[] };
        given.values.get_or_init(|| given.places.iter().filter_map(|(start, after)| self.value_at(*start, *after)).collect())
    }

    /// The names that the code of a range reads. With `is_carried` only those whose value the expression passes on: not the
    /// arguments of a call, but for those of a `join`.
    pub fn names_in(&self, from: usize, to: usize, is_carried: bool) -> Vec<NameRead<'t>> {
        let mut names = Vec::new();
        let mut last = "";
        let mut at = from;
        while at < to {
            let word = if self.is_code(at) { self.word_at(at) } else { "" };
            if !word.is_empty() {
                let dot = at.checked_sub(if self.is_byte_before(at, b'#') { 2 } else { 1 });
                let is_member = dot.is_some_and(|dot| self.byte(dot) == b'.' && !self.is_byte_before(dot, b'.'));
                at += word.len();
                if !word.starts_with(|first: char| first.is_ascii_digit()) {
                    let is_opened = js_regex!(r"^(?:!?\??\.|!?\[)").test(&self.source[at..]);
                    names.push(NameRead { name: word, is_member, is_own: is_member && last == "this", is_opened });
                }
                last = word;
                continue;
            }
            let is_call = |byte: u8| is_word(byte) || matches!(byte, b')' | b'>' | b']');
            if is_carried && self.is_code(at) && self.byte(at) == b'(' && at > 0 && is_call(self.byte(at - 1)) && last != "join" {
                at = self.closer_of.get(&at).copied().unwrap_or(at);
            }
            at = self.after(at);
        }
        names
    }

    /// Where a value begins, without the parentheses, the space and the comments around it.
    pub fn start_of(&self, value: &OwnValue) -> usize {
        self.unwrapped(value.from)
    }

    fn give(&mut self, name: &'t str, start: usize, by: usize) {
        self.given.entry(name).or_default().places.push((start, by));
    }

    /// The byte at a place, 0 behind the end.
    fn byte(&self, at: usize) -> u8 {
        self.source.as_bytes().get(at).copied().unwrap_or_default()
    }

    fn is_byte_before(&self, at: usize, byte: u8) -> bool {
        at > 0 && self.byte(at - 1) == byte
    }

    fn kind(&self, at: usize) -> Option<Part> {
        self.spans.kinds.get(at).copied()
    }

    fn is_code(&self, at: usize) -> bool {
        self.kind(at) == Some(Part::Code)
    }

    fn char_at(&self, at: usize) -> Option<char> {
        self.source[at..].chars().next()
    }

    /// The place of the next character.
    fn after(&self, at: usize) -> usize {
        at + self.char_at(at).map_or(1, char::len_utf8)
    }

    /// The word that ends right before a place, often none.
    fn word_before(&self, end: usize) -> &'t str {
        let start = self.source.as_bytes()[..end].iter().rposition(|byte| !is_word(*byte)).map_or(0, |other| other + 1);
        &self.source[start..end]
    }

    fn word_at(&self, at: usize) -> &'t str {
        let rest = &self.source[at.min(self.source.len())..];
        &rest[..rest.bytes().position(|byte| !is_word(byte)).unwrap_or(rest.len())]
    }

    /// The first character from here on that is neither space nor comment.
    fn next(&self, mut at: usize) -> usize {
        while let Some(kind) = self.kind(at) {
            match kind {
                Part::Comment => at += 1,
                Part::Code if self.char_at(at).is_some_and(is_space) => at = self.after(at),
                _ => break,
            }
        }
        at
    }

    fn is_arrow(&self, at: usize) -> bool {
        self.is_code(at) && self.source[at..].starts_with("=>")
    }

    /// Whether the statement ends at a line end. `before` is the last code before it.
    fn line_ends(&self, before: usize, line_end: usize) -> bool {
        let last = self.byte(before);
        if self.is_code(before) && (b"=+-*/%&|^?:.,<!~".contains(&last) || (last == b'>' && self.is_byte_before(before, b'='))) {
            return false;
        }
        let next = self.next(line_end);
        match self.kind(next) {
            None => true,
            Some(Part::TemplateText) => false,
            Some(Part::Code) => !b".?:&|+-*/%,=<>^([".contains(&self.byte(next)) && !matches!(self.word_at(next), "as" | "satisfies" | "instanceof" | "in"),
            Some(_) => true,
        }
    }

    /// The end of the expression or the type that begins here, or the first place in it where `stops` says so. That is asked with
    /// the place and with that of the last code before it.
    fn expression_end(&self, from: usize, stops: &dyn Fn(usize, usize) -> bool) -> usize {
        let (mut angles, mut before, mut at, mut steps) = (0, from, from, 0);
        while let Some(kind) = self.kind(at).filter(|_| steps < MAX_VALUE_STEPS) {
            if !matches!(kind, Part::Comment | Part::Literal) {
                steps += self.char_at(at).map_or(1, char::len_utf16);
            }
            match kind {
                Part::Comment => at += 1,
                Part::Literal => {
                    before = at;
                    at += 1;
                }
                Part::TemplateText => {
                    at = self.template_end.get(&at).copied().unwrap_or_else(|| self.after(at));
                    before = at - 1;
                }
                Part::Code if self.char_at(at).is_some_and(is_space) => {
                    if self.byte(at) == b'\n' && angles == 0 && before > from && self.line_ends(before, at) {
                        return at;
                    }
                    at = self.next(at);
                }
                Part::Code => {
                    if angles == 0 && stops(at, before) {
                        return at;
                    }
                    match self.byte(at) {
                        b';' | b')' | b']' | b'}' => return at,
                        b',' if angles == 0 => return at,
                        b'(' | b'[' | b'{' => {
                            let Some(&close) = self.closer_of.get(&at) else { return at };
                            before = close;
                            at = close + 1;
                            continue;
                        }
                        b'<' if at > 0 && is_word(self.byte(at - 1)) => angles += 1,
                        b'>' if !self.is_byte_before(at, b'=') && angles > 0 => angles -= 1,
                        _ => {}
                    }
                    // The second half of a character of two units is one more.
                    before = at + self.char_at(at).map_or(0, |sign| sign.len_utf16() - 1);
                    at = self.after(at);
                }
            }
        }
        at
    }

    /// Behind the type arguments that open here. Nothing where `<` compares.
    fn past_type_arguments(&self, open: usize) -> Option<usize> {
        let mut depth = 0;
        let (mut at, mut steps) = (open, 0);
        while at < self.source.len() && steps < MAX_TYPE_ARGUMENT_STEPS {
            match self.byte(at) {
                b'(' | b'[' | b'{' => at = *self.closer_of.get(&at)?,
                b'<' => depth += 1,
                b'>' if !self.is_byte_before(at, b'=') => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(at + 1);
                    }
                }
                b';' | b')' | b']' | b'}' => return None,
                _ => {}
            }
            steps += self.char_at(at).map_or(1, char::len_utf16);
            at = self.after(at);
        }
        None
    }

    /// Where the value here begins, behind the parentheses around it.
    fn unwrapped(&self, at: usize) -> usize {
        let mut at = self.next(at);
        while self.is_code(at) && self.byte(at) == b'(' && !self.is_function(at) {
            at = self.next(at + 1);
        }
        at
    }

    /// Whether the value here, itself in no parentheses, is a function.
    fn is_function(&self, mut at: usize) -> bool {
        loop {
            if !self.is_code(at) {
                return false;
            }
            if self.byte(at) == b'<' {
                return true;
            }
            if self.byte(at) == b'(' {
                let after = self.closer_of.get(&at).map(|close| self.next(close + 1));
                return after.is_some_and(|after| self.is_arrow(after) || (self.is_code(after) && self.byte(after) == b':'));
            }
            let word = self.word_at(at);
            if word == "function" {
                return true;
            }
            let after = self.next(at + word.len());
            if word.is_empty() || self.is_arrow(after) {
                return !word.is_empty();
            }
            if word != "async" || after >= self.source.len() || b".,;)]}".contains(&self.byte(after)) {
                return false;
            }
            at = after;
        }
    }

    /// What the name that begins at `start` is given by the code at `after`. Nothing for a call, a comparison and an operand.
    fn value_at(&self, start: usize, after: usize) -> Option<OwnValue> {
        let ahead = &self.source[..start - usize::from(self.is_byte_before(start, b'#'))];
        let ahead = trim_end(ahead).len();
        let before = ahead.checked_sub(1).filter(|before| self.is_code(*before)).map_or(0, |before| self.byte(before));
        let word = self.word_before(ahead);
        let is_dotted = before == b'.' && !self.is_byte_before(ahead - 1, b'.');
        let is_operand = is_dotted || is_before_operand(before) || is_operand_word(word);
        let value = |from: usize, to: usize, kind: ValueKind| {
            let kind = if self.is_function(self.unwrapped(from)) { ValueKind::Function } else { kind };
            Some(OwnValue { kind, is_dotted, from, to })
        };
        match self.byte(after) {
            b'.' => {
                let open = after + self.source[after..].find('(')?;
                Some(OwnValue { kind: ValueKind::Value, is_dotted, from: open + 1, to: self.closer_of.get(&open).copied().unwrap_or(open + 1) })
            }
            b'(' | b'<' => {
                let open = if self.byte(after) == b'(' { after } else { self.next(self.past_type_arguments(after)?) };
                let close = *self.closer_of.get(&open).filter(|_| self.byte(open) == b'(' && !is_dotted)?;
                let mut body = self.next(close + 1);
                // `club(…): Type {`, and not `cond ? club(…) : other`.
                if self.byte(body) == b':' && self.is_code(body) && !is_operand {
                    body = self.expression_end(body + 1, &|at, last| {
                        self.byte(at) == b'{' && !b":|&".contains(&self.byte(last)) && !(self.byte(last) == b'>' && self.is_byte_before(last, b'='))
                    });
                }
                if self.byte(body) != b'{' || !self.is_code(body) {
                    return None;
                }
                let kind = if word == "get" { ValueKind::Getter } else { ValueKind::Function };
                Some(OwnValue { kind, is_dotted, from: open, to: self.closer_of.get(&body).copied().unwrap_or(body) })
            }
            b':' if is_operand => None,
            b':' => {
                let is_default = |at: usize, _: usize| self.byte(at) == b'=' && !b"=>".contains(&self.byte(at + 1)) && !b"=!<>".contains(&self.byte(at - 1));
                let end = self.expression_end(after + 1, &is_default);
                if self.byte(end) == b'=' {
                    value(end + 1, self.expression_end(end + 1, &|_, _| false), ValueKind::Value)
                } else {
                    value(after + 1, end, ValueKind::Property)
                }
            }
            _ => {
                let from = after + self.source[after..].find('=')? + 1;
                value(from, self.expression_end(from, &|_, _| false), ValueKind::Value)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::literal_spans::read_templates;

    fn with_names<T>(text: &str, ask: impl FnOnce(&OwnNames) -> T) -> T {
        ask(&read_own_names(text, &read_templates(text)))
    }

    /// The values that a text gives `club`, as `kind text`, with a `.` before a dotted one.
    fn given(text: &str) -> Vec<String> {
        with_names(text, |names| {
            let said = |value: &OwnValue| format!("{}{:?} {}", if value.is_dotted { "." } else { "" }, value.kind, text[value.from..value.to].trim());
            names.values_of("club").iter().map(said).collect()
        })
    }

    #[test]
    fn a_name_gets_values() {
        assert_eq!(given("const club = 1;\nclub ??= 2\nparts.club = 3, club == 4, club => 5"), ["Value 1", "Value 2", ".Value 3"]);
        assert_eq!(given("run({ club: 1, 'x': cond ? club : 2 })"), ["Property 1"]);
        assert_eq!(given("const { league, club } = load(1)\nrows[club] = 2; club['a'] = 3"), ["Value load(1)", "Value 3"]);
        assert_eq!(given("club.push(7); club.unshift (8"), ["Value 7", "Value "]);
        assert_eq!(given("function run(club: Club = first()) {}"), ["Value first()"]);
    }

    #[test]
    fn a_function_is_told_from_a_call() {
        assert_eq!(given("function club(a): Club { b }"), ["Function (a): Club { b"]);
        assert_eq!(given("class A { get club() { b } club<T>(a) { c } }"), ["Getter () { b", "Function (a) { c"]);
        assert_eq!(given("club(1); a.club(1) {} ; club < 2"), Vec::<String>::new());
        assert_eq!(given("const club = async (a) => a\nlet b"), ["Function async (a) => a"]);
        assert_eq!(given("const club = async async async function () {}"), ["Function async async async function () {}"]);
        assert_eq!(given("const club = (/* a */ (function () {}))"), ["Function (/* a */ (function () {}))"]);
        assert_eq!(given("const club = cond ? club(1) : { a: 2 }"), ["Value cond ? club(1) : { a: 2 }"]);
    }

    #[test]
    fn a_value_ends_with_its_statement() {
        assert_eq!(given("club = a\n  .b +\n c\nd"), ["Value a\n  .b +\n c"]);
        assert_eq!(given("club = a as Map<A, B>, d"), ["Value a as Map<A, B>"]);
        assert_eq!(given("club = `a ${b} c`\n`d`; e"), ["Value `a ${b} c`\n`d`"]);
        assert_eq!(given("club = 'a;' /* ; */ + 1\n// e\nd"), ["Value 'a;' /* ; */ + 1"]);
        assert_eq!([given("club =é\nd"), given("club =😀\nd")].concat(), ["Value é\nd", "Value 😀"]);
        let is_cut = |text: String| with_names(&text, |names| names.values_of("club")[0]).to;
        assert_eq!(is_cut(format!("club ={}; d", "1+".repeat(600))), 1_006);
        assert_eq!(given(&format!("club<{}>(a) {{ b }}", "A".repeat(1_000))), Vec::<String>::new());
        assert_eq!(given(&format!("club<{}>(a) {{ b }}", "A".repeat(998))), ["Function (a) { b"]);
    }

    #[test]
    fn an_expression_reads_names() {
        let read = |text: &str, is_carried: bool| {
            with_names(text, |names| {
                let said = |read: &NameRead| {
                    format!(
                        "{}{}{}{}",
                        if read.is_member { "." } else { "" },
                        read.name,
                        if read.is_own { "!" } else { "" },
                        if read.is_opened { "?" } else { "" }
                    )
                };
                names.names_in(0, text.len(), is_carried).iter().map(said).collect::<Vec<_>>().join(" ")
            })
        };
        assert_eq!(read("a?.b + this.#c + 'd' + 2 + [...e] + f![0] /* g */", false), "a? .b this? .c! e f?");
        assert_eq!(read("run(a) + rows.map(b).join(c) + (d)", true), "run rows? .map .join c d");
        assert_eq!(read("run(a) + (d)", false), "run a d");
    }

    #[test]
    fn a_value_begins_behind_its_parentheses() {
        assert_eq!(with_names("club = ( /* a */ (b))", |names| names.start_of(&names.values_of("club")[0])), 18);
    }
}
