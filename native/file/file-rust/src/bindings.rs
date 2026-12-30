//! What the names of one function are bound to, read in one pass over its body.

use js_regex::js_regex;
use lookup::{LookupMap, LookupSet};
use model::{is_word_byte, trim, trim_end, trim_start};

use crate::rust_code::RustCode;
use crate::text::{first_units, last_units};

/// A name that a `let` gives a value.
pub struct Binding<'t> {
    /// The value as it is written.
    pub value: &'t str,
    /// The place of the `let`, and of its value.
    pub at: usize,
    pub from: usize,
    /// The end of the block that the `let` stands in.
    pub until: usize,
}

/// The names of a function. Those of a function in it are left out.
#[derive(Default)]
pub struct Names<'t> {
    bindings: Vec<Binding<'t>>,
    /// The bindings of each plain name that a `let` has.
    lets: LookupMap<&'t str, Vec<usize>>,
    /// What a pattern binds, a closure, a loop or a match, and what a value is assigned to.
    taken: LookupSet<&'t str>,
    /// The places of each name.
    uses: LookupMap<&'t str, Vec<usize>>,
}

/// A pair of brackets in a body while it is read.
#[derive(Default)]
struct Level {
    lets: Vec<usize>,
    /// The `let` whose value is read.
    value: Option<usize>,
    /// It is the block of an arm (`pattern => { … }`).
    is_arm: bool,
    /// Where the pattern of the next arm can begin.
    arm_from: usize,
    /// Where the block of the last arm begins.
    block: Option<usize>,
}

impl<'t> Names<'t> {
    /// The names of the function at an index of the list. `inner`: the functions in it.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.readNames@3fff97e1fadb
    pub fn of(code: &RustCode<'t>, function: usize, inner: &[usize]) -> Self {
        let start = code.functions[function].from;
        let body = body(code, function, inner);
        let mut names = Names::default();
        for found in js_regex!(r"(?<![\w.])[a-z_]\w*", "g").match_all(body) {
            names.uses.entry(found.as_str()).or_default().push(start + found.start());
        }
        // The places in the body of each `let` of a plain name, and of its `=`.
        let (mut plain, mut equals) = (LookupMap::new(), LookupSet::new());
        for found in js_regex!(r"\blet\s+(?:mut\s+)?([a-z_]\w*)\s*(?::(?!:)[^=;]*)?=(?!=)", "g").match_all(body) {
            // `if let club = …` is a pattern of its own block.
            if js_regex!(r"\b(?:if|while)\s+$").test(last_units(&body[..found.start()], 12)) {
                continue;
            }
            let index = names.bindings.len();
            names.bindings.push(Binding { value: "", at: start + found.start(), from: start + found.end(), until: code.functions[function].to });
            plain.insert(found.start(), index);
            equals.insert(found.end() - 1);
            names.lets.entry(found.get(1).unwrap_or_default()).or_default().push(index);
        }
        for found in js_regex!(r"(?<![\w.])([a-z_]\w*)\s*(?:[-+*\/%&|^]|<<|>>)?=(?![=>])", "g").match_all(body) {
            if let Some(name) = found.get(1).filter(|_| !equals.contains(&(found.end() - 1))) {
                names.taken.insert(name);
            }
        }
        for found in js_regex!(r"\blet\s+((?:\.\.=|[^=;])*)=(?!=)|\bfor\s+([^;=]{1,400}?)\s+in\b", "g").match_all(body) {
            if !plain.contains_key(&found.start()) {
                names.take(found.first_of(1..=2).unwrap_or_default());
            }
        }
        names.read_blocks(code, start, body, &plain);
        names
    }

    /// Every word of a pattern in small letters, the names of its fields and types too.
    fn take(&mut self, pattern: &'t str) {
        for found in js_regex!(r"\b[a-z_]\w*", "g").match_all(pattern) {
            self.taken.insert(found.as_str());
        }
    }

    /// Finds where the value of each `let` ends and the block that it stands in, and what arms and closures bind.
    fn read_blocks(&mut self, code: &RustCode<'t>, start: usize, body: &'t str, plain: &LookupMap<usize, usize>) {
        let bytes = body.as_bytes();
        let mut open = vec![Level::default()];
        let (mut pipe, mut at) = (None, 0);
        while at < bytes.len() {
            let is_outermost = open.len() == 1;
            let Some(top) = open.last_mut() else { return };
            match bytes[at] {
                b'l' => {
                    if let Some(binding) = plain.get(&at) {
                        top.lets.push(*binding);
                        top.value = Some(*binding);
                    }
                }
                b'(' | b'[' | b'{' => {
                    let is_arm = top.block == Some(at);
                    open.push(Level { is_arm, arm_from: at + 1, ..Level::default() });
                }
                b')' | b']' | b'}' => {
                    for binding in &top.lets {
                        self.bindings[*binding].until = start + at;
                    }
                    let is_arm = top.is_arm;
                    if !is_outermost {
                        open.pop();
                    }
                    // An arm that is a block needs no comma behind it.
                    if let Some(around) = open.last_mut().filter(|_| is_arm) {
                        around.arm_from = at + 1;
                    }
                }
                b',' => top.arm_from = at + 1,
                b';' => {
                    top.arm_from = at + 1;
                    if let Some(binding) = top.value.take() {
                        let binding = &mut self.bindings[binding];
                        binding.value = trim(code.forms.kept_text.get(binding.from..start + at).unwrap_or_default());
                    }
                }
                b'=' if bytes.get(at + 1) == Some(&b'>') => {
                    let pattern = &body[top.arm_from..at];
                    let after = first_units(&body[at + 2..], 198);
                    top.arm_from = at + 2;
                    top.block = Some(at + 2 + after.len() - trim_start(after).len());
                    self.take(pattern);
                }
                b'|' if pipe != Some(at) => {
                    if bytes.get(at + 1) == Some(&b'|') {
                        at += 1;
                    } else if opens_closure(body, at) {
                        pipe = closing_pipe(body, at);
                        if let Some(end) = pipe {
                            self.take(&body[at + 1..end]);
                        }
                    }
                }
                _ => {}
            }
            at += 1;
        }
    }

    /// The one `let` that gives a name its value, seen from a place. None too: something else binds the name or is assigned to
    /// it.
    ///
    // port: src/extractors/plugins/rust/own-servers.ts#OwnServers.binding@ec8aa5379094
    pub fn binding(&self, name: &str, at: usize) -> Option<&Binding<'t>> {
        let [index] = self.lets.get(name)?[..] else { return None };
        Some(&self.bindings[index]).filter(|bound| !self.taken.contains(name) && bound.at < at && at < bound.until)
    }

    /// Whether the function binds a name in any way.
    pub fn has(&self, name: &str) -> bool {
        self.lets.contains_key(name) || self.taken.contains(name)
    }

    pub fn uses(&self, name: &str) -> &[usize] {
        self.uses.get(name).map_or(&[], Vec::as_slice)
    }
}

/// The body of a function up to its last bracket, with blanks for the functions in it.
fn body<'t>(code: &RustCode<'t>, function: usize, inner: &[usize]) -> &'t str {
    let (text, of) = (code.forms.code_text, &code.functions[function]);
    if inner.is_empty() {
        return &text[of.from..of.to];
    }
    let (mut body, mut from) = (String::with_capacity(of.to - of.from), of.from);
    for inner in inner.iter().map(|index| &code.functions[*index]) {
        body.push_str(text.get(from..inner.at).unwrap_or_default());
        body.extend(std::iter::repeat_n(' ', inner.to + 1 - inner.at));
        from = inner.to + 1;
    }
    body.push_str(text.get(from..of.to).unwrap_or_default());
    code.forms.hold(0, body)
}

/// Whether the `|` at a place begins the parameters of a closure. After a value it is an operator.
///
// port: src/extractors/plugins/rust/own-servers.ts#opensClosure@8204502db020
// port: src/extractors/plugins/rust/own-servers.ts#WORDS_BEFORE_CLOSURE@ed462d0ffd94
fn opens_closure(code: &str, at: usize) -> bool {
    let is_after_a_value = |byte: &u8| is_word_byte(*byte) || matches!(byte, b')' | b']' | b'}' | b'"' | b'\'' | b'?');
    !trim_end(&code[..at]).as_bytes().last().is_some_and(is_after_a_value)
        || matches!(path_before(code, at).0, "move" | "return" | "async" | "static" | "in" | "else" | "break")
}

/// The word or the path that ends before a place, without its `::<…>`, and where it begins: `run` of `next.run`,
/// `tokio::time::sleep`.
///
// port: src/extractors/plugins/rust/own-servers.ts#pathBefore@3854b3373ca2
pub fn path_before(code: &str, end: usize) -> (&str, usize) {
    let mut before = trim_end(&code[..end]);
    if before.ends_with('>') {
        let near = last_units(before, 120);
        let Some(generics) = near.rfind("::<") else { return ("", before.len()) };
        before = &before[..before.len() - near.len() + generics];
    }
    let length = before.bytes().rev().take_while(|byte| is_word_byte(*byte) || *byte == b':').count();
    let at = before.len() - length;
    (&before[at..], at)
}

/// Where the parameters of a closure end that begin at a place.
///
// port: src/extractors/plugins/rust/own-servers.ts#closingPipe@3b7aa87ebed9
fn closing_pipe(code: &str, at: usize) -> Option<usize> {
    let mut depth = 0;
    for (index, byte) in first_units(&code[at + 1..], 1999).bytes().enumerate() {
        let here = at + 1 + index;
        match byte {
            b'|' if depth == 0 => return Some(here),
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' if depth == 0 => return None,
            b')' | b']' | b'}' => depth -= 1,
            b';' if depth == 0 => return None,
            b'=' if depth == 0 && code.as_bytes().get(here + 1) == Some(&b'>') => return None,
            _ => {}
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    /// The value of a name at the last `HERE` of a function.
    fn value(body: &str, name: &str) -> String {
        let text = ["fn play() {\n", body, "\n}"].concat();
        with_forms(&text, |forms| {
            let code = RustCode::of(forms);
            let inner: Vec<usize> = (1..code.functions.len()).collect();
            let names = Names::of(&code, 0, &inner);
            names.binding(name, text.rfind("HERE").unwrap()).map_or("-", |bound| bound.value).to_string()
        })
    }

    #[test]
    fn a_name_has_the_value_of_its_let() {
        assert_eq!(value("let mut club: Vec<Club> = [\"a; b\", f({ 1; 2 })] ; HERE", "club"), "[\"a; b\", f({ 1; 2 })]");
        assert_eq!(value("{ let club = 1; } HERE", "club"), "-");
        assert_eq!(value("{ let club = 1; HERE }", "club"), "1");
        assert_eq!(value("HERE; let club = 1;", "club"), "-");
        assert_eq!(value("fn inner() { let club = 2; club = 3; } let club = 1; HERE", "club"), "1");
        assert_eq!(value("if a == b && club != 1 {} a.club = 2; let club = 1; HERE", "club"), "1");
    }

    #[test]
    fn a_name_that_is_bound_twice_has_none() {
        let takes = [
            "let club = 2;",
            "club = 2;",
            "club <<= 2;",
            "if let club = 2 {}",
            "let (club, b) = c;",
            "for (a, club) in clubs {}",
            "match a { Off => {} Live { club } => {} }",
            "match a { Off => 1, club if club.is_on() => {} }",
            "clubs.map(|club| 1);",
            "clubs.map(move |a, Live { club, .. }| 1);",
            "a(b | c, |club: u8| 1);",
        ];
        for take in takes {
            assert_eq!(value(&["let club = 1; ", take, " HERE"].concat(), "club"), "-", "{take}");
        }
        for keeps in
            ["a(b | club | c);", "a || club;", "clubs.map(|| club);", "match a { 1 => club, _ => 2 }", "a[1] | club;", "if club >= 1 {}", "a | b; club | c;"]
        {
            assert_eq!(value(&["let club = 1; ", keeps, " HERE"].concat(), "club"), "1", "{keeps}");
        }
    }

    #[test]
    fn a_path_ends_before_a_place() {
        let of = |text: &'static str| path_before(text, text.len());
        assert_eq!(
            [of("a.next"), of("(tokio::time::sleep  "), of("f::a::<Vec<u8>> "), of("a > "), of("")],
            [("next", 2), ("tokio::time::sleep", 1), ("f::a", 0), ("", 3), ("", 0)]
        );
        let far = |length: usize| ["a::<", &"b".repeat(length), ">"].concat();
        assert_eq!((path_before(&far(116), 121).0, path_before(&far(117), 122).0), ("a", ""));
    }

    #[test]
    fn the_parameters_of_a_closure_end() {
        assert_eq!(["|a, (b | c)| d", "|a) b|", "|a; b|", "|a => b|", "|a"].map(|text| closing_pipe(text, 0)), [Some(11), None, None, None, None]);
        let far = |length: usize| closing_pipe(&["|", &"a".repeat(length), "|"].concat(), 0).is_some();
        assert_eq!((far(1998), far(1999)), (true, false));
    }
}
