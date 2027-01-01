//! A second look at two findings: markup that is put into a page, of which every value may be escaped, and a shell that is handed
//! nothing but what is written in the call.
//!
//! A pattern finds every `innerHTML = …` with a value in it. Here that value is read: what a `${…}` holds and what is joined to a
//! text with `+` is a hole, and one that builds markup itself is judged by its own holes. The finding is a small one when there is
//! a hole and all of them are safe: the result of an escaper, a number, a length.

use file_core::Judgement;
use js_regex::{dynamic, escape, js_regex};
use lookup::LookupSet;
use model::{first_units, last_units, trim, trim_end, trim_start, SecuritySeverity};

use crate::node_utils::is_name;
use crate::shared::node_helpers::unquoted;

/// A callee whose name says that its result is safe in markup.
// port: src/extractors/plugins/javascript/html-escapes.ts#SAFE_CALLEE@dfbb5b10e0fb
fn is_safe_callee(name: &str) -> bool {
    js_regex!(r"^(?:[\w$]+\.)*(?:esc(?:[A-Z_]\w*)?|escape\w*|\w*Escape\w*|\w*_escape\w*|sanitize\w*|\w*Sanitize\w*|purify|encodeURI(?:Component)?|Number|parseInt|parseFloat|Math\.\w+)$").test(name)
}

/// How far a statement is read, in UTF-16 units.
// port: src/extractors/plugins/javascript/html-escapes.ts#MAX_STATEMENT@3ae017805da5
const MAX_STATEMENT: usize = 6000;

/// What is open where a text is read.
#[derive(Clone, Copy)]
enum Open {
    Quote(u8),
    Group(usize),
}

/// The place behind the text, the template or the group that begins at `at`: one past the end of `text` where that ends in a
/// backslash of a quoted text. A quoted text ends at the end of its line too, before the line feed.
// port: src/extractors/plugins/javascript/html-escapes.ts#skipQuoted@30dedeed6389
// port: src/extractors/plugins/javascript/html-escapes.ts#skipBalanced@e014c8f34022
fn behind(text: &str, at: usize) -> usize {
    let bytes = text.as_bytes();
    let begins = |at: usize| if is_quote(bytes[at]) { Open::Quote(bytes[at]) } else { Open::Group(1) };
    let mut around = Vec::new();
    let mut open = begins(at);
    let mut at = at + 1;
    while let Some(&byte) = bytes.get(at) {
        let mut ends = false;
        match &mut open {
            Open::Quote(_) if byte == b'\\' => {
                at += 1 + text[at + 1..].chars().next().map_or(1, char::len_utf8);
                continue;
            }
            Open::Quote(quote) if byte == *quote => ends = true,
            Open::Quote(b'`') => {
                if byte == b'$' && bytes.get(at + 1) == Some(&b'{') {
                    around.push(open);
                    open = Open::Group(1);
                    at += 1;
                }
            }
            Open::Quote(_) if byte == b'\n' => {
                let Some(outer) = around.pop() else { return at };
                open = outer;
                continue;
            }
            Open::Quote(_) => {}
            Open::Group(depth) => match byte {
                b'\'' | b'"' | b'`' => {
                    around.push(open);
                    open = Open::Quote(byte);
                }
                b'(' | b'[' | b'{' => *depth += 1,
                b')' | b']' | b'}' => {
                    *depth -= 1;
                    ends = *depth == 0;
                }
                _ => {}
            },
        }
        at += 1;
        if ends {
            let Some(outer) = around.pop() else { return at };
            open = outer;
        }
    }
    at
}

fn is_quote(byte: u8) -> bool {
    matches!(byte, b'\'' | b'"' | b'`')
}

fn opens(byte: u8) -> bool {
    matches!(byte, b'(' | b'[' | b'{')
}

/// `text.slice(from, to)`: both may lie past the end or inside a character, and `to` before `from`.
fn part(text: &str, from: usize, to: usize) -> &str {
    let from = text.floor_char_boundary(from);
    &text[from..text.floor_char_boundary(to).max(from)]
}

/// The characters of a text that are in no quotes and in no brackets.
struct Outside<'t> {
    text: &'t str,
    at: usize,
}

impl<'t> Outside<'t> {
    fn of(text: &'t str) -> Outside<'t> {
        Outside { text, at: 0 }
    }
}

impl Iterator for Outside<'_> {
    type Item = (usize, u8);

    fn next(&mut self) -> Option<(usize, u8)> {
        loop {
            let at = self.at;
            let byte = *self.text.as_bytes().get(at)?;
            if is_quote(byte) || opens(byte) {
                self.at = behind(self.text, at);
            } else {
                self.at = at + 1;
                return Some((at, byte));
            }
        }
    }
}

/// Whether a statement goes on after the end of a line, by what is written before it and after: `/[+(,?:=]$/` and `/^[.+?:]/`.
fn goes_on(before: &str, after: &str, also: &[u8]) -> bool {
    let last = trim_end(before).bytes().last();
    let next = trim_start(first_units(after, 199)).bytes().next();
    last.is_some_and(|byte| b"+(,?:=".contains(&byte)) || next.is_some_and(|byte| b".+?:".contains(&byte) || also.contains(&byte))
}

/// What is written from `from` up to one of `ends` or a bracket that closes, outside of brackets and quotes, or up to the end of
/// the line that ends the statement. None where it is too long.
fn written<'t>(source: &'t str, from: usize, ends: &[u8], may_begin_later: bool) -> Option<&'t str> {
    let text = &source[from..];
    let end = first_units(text, MAX_STATEMENT).len();
    let mut outside = Outside::of(text);
    let stop = loop {
        if outside.at >= end {
            break outside.at;
        }
        // What is skipped may reach past the end, and then nothing behind it is looked at.
        match outside.next() {
            Some((at, _)) if at >= end => break at,
            Some((at, byte)) if ends.contains(&byte) || matches!(byte, b')' | b'}' | b']') => break at,
            Some((at, b'\n')) => {
                let before = trim_end(&text[..at]);
                if !(may_begin_later && before.is_empty() || goes_on(before, &text[at + 1..], b"")) {
                    break at;
                }
            }
            Some(_) => {}
            None => break outside.at,
        }
    };
    (stop < end || end == text.len()).then(|| trim(part(text, 0, stop)))
}

/// The right side of the assignment that begins at `at`.
// port: src/extractors/plugins/javascript/html-escapes.ts#rightHandSide@5c5bf65b8ab7
fn right_side(source: &str, at: usize) -> Option<&str> {
    let equals = at + source[at..].find('=')?;
    written(source, equals + 1, b";", false)
}

/// The value that begins at `from`. None where nothing is written.
// port: src/extractors/plugins/javascript/html-escapes.ts#valueAt@12ea125bbcea
fn value_at(source: &str, from: usize) -> Option<&str> {
    written(source, from, b";,", true).filter(|value| !value.is_empty())
}

/// What is between the places where a text is cut, without the empty ones.
fn pieces(text: &str, mut cuts: impl FnMut(usize, usize, u8) -> bool) -> Vec<&str> {
    let mut found = Vec::new();
    let mut from = 0;
    for (at, byte) in Outside::of(text) {
        if cuts(from, at, byte) {
            found.push(&text[from..at]);
            from = at + 1;
        }
    }
    found.push(&text[from..]);
    found.into_iter().map(trim).filter(|piece| !piece.is_empty()).collect()
}

/// What is joined by `+`.
// port: src/extractors/plugins/javascript/html-escapes.ts#concatOperands@53eb9b3eea24
fn joined(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    pieces(text, |_, at, byte| byte == b'+' && !matches!(bytes.get(at + 1), Some(b'+' | b'=')) && (at == 0 || bytes[at - 1] != b'+'))
}

// port: src/extractors/plugins/javascript/html-escapes.ts#splitTop@ee9013f0ffee
fn listed(text: &str) -> Vec<&str> {
    pieces(text, |_, _, byte| byte == b',')
}

/// The statements of a body and the values of a list.
// port: src/extractors/plugins/javascript/html-escapes.ts#statementsOf@f3c11baa196b
fn statements_of(body: &str) -> Vec<&str> {
    pieces(body, |from, at, byte| match byte {
        b';' | b',' => true,
        b'\n' => {
            let before = trim_end(&body[from..at]);
            !before.is_empty() && !goes_on(before, &body[at + 1..], b")]")
        }
        _ => false,
    })
}

/// What the `${…}` of a template hold.
// port: src/extractors/plugins/javascript/html-escapes.ts#templateHoles@fbff6da1a808
fn template_holes(template: &str) -> Vec<&str> {
    let bytes = template.as_bytes();
    let mut holes = Vec::new();
    let mut at = 1;
    while at + 1 < bytes.len() {
        match bytes[at] {
            b'\\' => at += 1 + template[at + 1..].chars().next().map_or(1, char::len_utf8),
            b'$' if bytes[at + 1] == b'{' => {
                let end = behind(template, at + 1);
                holes.push(trim(part(template, at + 2, end - 1)));
                at = end;
            }
            _ => at += 1,
        }
    }
    holes
}

// port: src/extractors/plugins/javascript/html-escapes.ts#isStringLiteral@8ea703e457e3
fn is_string(text: &str) -> bool {
    text.starts_with(['\'', '"']) && spans(text)
}

// port: src/extractors/plugins/javascript/html-escapes.ts#isTemplateLiteral@2ed921d55315
fn is_template(text: &str) -> bool {
    text.starts_with('`') && spans(text)
}

/// Whether what begins with the text ends with it.
// port: src/extractors/plugins/javascript/html-escapes.ts#spans@f10f1a3d9de3
fn spans(text: &str) -> bool {
    behind(text, 0) == text.len()
}

/// The two values of `isHome ? home : away`. One in the second stays there. `?.` and `??` ask nothing.
// port: src/extractors/plugins/javascript/html-escapes.ts#ternaryBranches@c463d3eb2452
fn branches(text: &str) -> Option<[&str; 2]> {
    let bytes = text.as_bytes();
    let mut asks = None;
    let mut nested = 0;
    let mut outside = Outside::of(text);
    while let Some((at, byte)) = outside.next() {
        match (byte, asks) {
            (b'?', _) if bytes.get(at + 1) == Some(&b'?') || bytes.get(at + 1) == Some(&b'.') && !bytes.get(at + 2).is_some_and(u8::is_ascii_digit) => {
                outside.at = at + 2;
            }
            (b'?', None) => asks = Some(at),
            (b'?', Some(_)) => nested += 1,
            (b':', Some(_)) if nested > 0 => nested -= 1,
            (b':', Some(asked)) => {
                let both = [trim(&text[asked + 1..at]), trim(&text[at + 1..])];
                return both.iter().all(|branch| !branch.is_empty()).then_some(both);
            }
            _ => {}
        }
    }
    None
}

fn without_brackets(text: &str) -> &str {
    let mut text = trim(text);
    while text.starts_with('(') && spans(text) {
        text = trim(unquoted(text));
    }
    text
}

/// The names that are declared where a value stands, each with its value: the last one of a place, by its number.
#[derive(Default)]
struct Locals<'t> {
    all: Vec<(&'t str, &'t str, Scope)>,
}

type Scope = Option<usize>;

impl<'t> Locals<'t> {
    fn declare(&mut self, name: &'t str, value: &'t str, scope: Scope) -> Scope {
        self.all.push((name, value, scope));
        Some(self.all.len() - 1)
    }

    fn value(&self, name: &str, mut scope: Scope) -> Option<&'t str> {
        while let Some(local) = scope {
            let (own, value, before) = self.all[local];
            if own == name {
                return Some(value);
            }
            scope = before;
        }
        None
    }

    /// Whether a value can hold no markup.
    // port: src/extractors/plugins/javascript/html-escapes.ts#isSafeValue@6337251f2621
    fn is_safe(&self, value: &'t str, scope: Scope) -> bool {
        let mut seen = LookupSet::new();
        // All of them have to be safe. The one that is read next is the last.
        let mut open = vec![(value, false)];
        while let Some((value, numbers_only)) = open.pop() {
            let value = without_brackets(value);
            if is_string(value) {
                if numbers_only {
                    return false;
                }
                continue;
            }
            if is_plainly_safe(value) {
                continue;
            }
            if let Some(both) = branches(value) {
                open.extend(both.into_iter().rev().map(|branch| (branch, numbers_only)));
                continue;
            }
            if is_name(value) {
                let Some(held) = self.value(value, scope).filter(|_| seen.insert(value)) else { return false };
                open.push((held, numbers_only));
                continue;
            }
            let Some(call) = js_regex!(r"^([\w$.]+)\s*\(").exec(value, 0).filter(|call| behind(value, call.end() - 1) == value.len()) else {
                return false;
            };
            if is_safe_callee(call.get(1).unwrap_or_default()) {
                continue;
            }
            // What is given nothing but numbers has nothing that can hold markup. A text names what the call reads, so it does
            // not count.
            let given = listed(part(value, call.end(), value.len() - 1));
            if given.is_empty() {
                return false;
            }
            open.extend(given.into_iter().rev().map(|value| (value, true)));
        }
        true
    }
}

/// A number, a length, or what a table of constants holds.
fn is_plainly_safe(value: &str) -> bool {
    js_regex!(r"^-?\d+(?:\.\d+)?$").test(value)
        || value.ends_with(".length") && joined(value).len() == 1 && branches(value).is_none()
        || js_regex!(r"\.toFixed\(\s*\d*\s*\)$").test(value) && !value.contains('`')
        || js_regex!(r"^[A-Z][A-Z0-9_]*(?:\[[^\]]*\]|\.[\w$]+)+$").test(value)
}

/// What a file writes into a name, and where: the names in it are looked for from there. None for what a sanitizer has made.
struct Written<'t> {
    value: Option<&'t str>,
    at: usize,
}

/// What is still to be judged.
enum Step<'t> {
    /// A value that becomes markup.
    Hole(&'t str, Scope, usize),
    /// Values joined by `+`, each one a hole.
    Joined(&'t str, Scope, usize),
    /// What is around markup, as in `clubs.map(…).join("")`: the markup is made in its brackets.
    Frame(&'t str, Scope, usize),
    /// What is in brackets.
    Statements(&'t str, Scope, usize),
    /// There has to be a hole more than so many.
    More(usize),
    /// A hole that is safe.
    Safe,
}

/// Counts the holes of a value that is put into a page. None when one of them is not safe.
struct Judge<'t> {
    source: &'t str,
    locals: Locals<'t>,
    holes: usize,
    followed: LookupSet<(usize, &'t str)>,
    /// The next one is the last.
    steps: Vec<Step<'t>>,
}

impl<'t> Judge<'t> {
    fn holes_of(mut self, value: &'t str, at: usize) -> Option<usize> {
        self.steps.push(Step::Joined(value, None, at));
        while let Some(step) = self.steps.pop() {
            match step {
                Step::Hole(value, scope, at) => self.hole(value, scope, at)?,
                Step::Joined(value, scope, at) => self.next(joined(value).into_iter().map(|one| Step::Hole(one, scope, at))),
                Step::Frame(frame, scope, at) => self.frame(frame, scope, at),
                Step::Statements(body, scope, at) => self.statements(body, scope, at),
                Step::More(before) if self.holes == before => return None,
                Step::More(_) => {}
                Step::Safe => self.holes += 1,
            }
        }
        Some(self.holes)
    }

    /// These are judged next, in this order.
    // port: src/extractors/plugins/javascript/html-escapes.ts#judgeExpr@73e01f643e9f
    fn next(&mut self, steps: impl IntoIterator<Item = Step<'t>>) {
        let from = self.steps.len();
        self.steps.extend(steps);
        self.steps[from..].reverse();
    }

    // port: src/extractors/plugins/javascript/html-escapes.ts#judgeHole@6b3e93653e68
    fn hole(&mut self, value: &'t str, scope: Scope, at: usize) -> Option<()> {
        let hole = without_brackets(value);
        if is_string(hole) {
            return Some(());
        }
        if self.locals.is_safe(hole, scope) {
            self.holes += 1;
            return Some(());
        }
        if let Some(both) = branches(hole) {
            self.next(both.map(|branch| Step::Hole(branch, scope, at)));
            return Some(());
        }
        if is_template(hole) {
            self.next(template_holes(hole).into_iter().map(|one| Step::Hole(one, scope, at)));
            return Some(());
        }
        if joined(hole).len() > 1 {
            self.steps.push(Step::Joined(hole, scope, at));
            return Some(());
        }
        if hole.contains(['(', '[', '{', '`']) {
            let before = self.holes;
            self.next([Step::Frame(hole, scope, at), Step::More(before)]);
            return Some(());
        }
        // A name that is not declared here: all that the file writes into it before this place.
        let is_outer = js_regex!(r"^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?$").test(hole) && self.locals.value(hole, scope).is_none();
        if !is_outer || self.followed.contains(&(at, hole)) {
            return None;
        }
        let values = outer_values(self.source, at, hole).filter(|values| !values.is_empty())?;
        self.followed.insert((at, hole));
        self.next(values.into_iter().map(|own| own.value.map_or(Step::Safe, |value| Step::Joined(value, scope, own.at))).collect::<Vec<_>>());
        Some(())
    }

    // port: src/extractors/plugins/javascript/html-escapes.ts#judgeFrame@ad7ea7c57eca
    fn frame(&mut self, frame: &'t str, scope: Scope, place: usize) {
        let mut steps = Vec::new();
        let mut at = 0;
        while let Some(&byte) = frame.as_bytes().get(at) {
            if !is_quote(byte) && !opens(byte) {
                at += 1;
                continue;
            }
            let end = behind(frame, at);
            if byte == b'`' {
                steps.extend(template_holes(part(frame, at, end)).into_iter().map(|hole| Step::Hole(hole, scope, place)));
            } else if opens(byte) {
                steps.push(Step::Statements(part(frame, at + 1, end - 1), scope, place));
            }
            at = end;
        }
        self.next(steps);
    }

    /// What is returned, and what an arrow gives, becomes markup. The rest is around it.
    // port: src/extractors/plugins/javascript/html-escapes.ts#judgeStatements@a89c26870974
    fn statements(&mut self, body: &'t str, mut scope: Scope, at: usize) {
        let mut steps = Vec::new();
        for mut piece in statements_of(body) {
            let mut is_value = false;
            if let Some(returns) = js_regex!(r"^return\b\s*").exec(piece, 0) {
                piece = &piece[returns.end()..];
                is_value = true;
            }
            if let Some(local) = js_regex!(r"^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$").exec(piece, 0) {
                scope = self.locals.declare(local.get(1).unwrap_or_default(), local.get(2).unwrap_or_default(), scope);
                continue;
            }
            if let Some(arrow) = js_regex!(r"^(?:async\s+)?[A-Za-z_$][\w$]*\s*=>\s*").exec(piece, 0) {
                piece = &piece[arrow.end()..];
                is_value = true;
            } else if let Some(open) = js_regex!(r"^(?:async\s*)?\(").exec(piece, 0) {
                let rest = part(piece, behind(piece, open.end() - 1), piece.len());
                if let Some(arrow) = js_regex!(r"^\s*=>\s*").exec(rest, 0) {
                    piece = &rest[arrow.end()..];
                    is_value = true;
                }
            }
            steps.push(if piece.starts_with('{') && spans(piece) {
                Step::Statements(unquoted(piece), scope, at)
            } else if is_value {
                Step::Hole(piece, scope, at)
            } else {
                Step::Frame(piece, scope, at)
            });
        }
        self.next(steps);
    }
}

/// What a file writes into a name before `at`: the value of the last declaration and all that is assigned after it, or, for a
/// parameter, what each call of its function gives; for a member all that any object is given. None where the file does not say,
/// or says what is not read here.
// port: src/extractors/plugins/javascript/html-escapes.ts#outerValues@a70d43f8a637
// port: src/extractors/plugins/javascript/html-escapes.ts#SANITIZED@ab3453a19228
fn outer_values<'t>(source: &'t str, at: usize, name: &str) -> Option<Vec<Written<'t>>> {
    if let Some((_, member)) = name.split_once('.') {
        return member_values(source, member);
    }
    let own = escape(name);
    let before = &source[..at];
    // What Mermaid draws is sanitized, unless the file says that it is not to be.
    let near = last_units(before, 2000);
    let is_drawn = near.contains("mermaid")
        && dynamic(&format!(
            r"\bmermaid\s*\.\s*render\s*\([\s\S]{{0,400}}?\.then\s*\(\s*(?:async\s*)?\(\s*\{{[^}}]*\b{own}\b|\{{[^}}]*\b{own}\b[^}}]*\}}\s*=\s*await\s+mermaid\s*\.\s*render\s*\("
        ), "g").expect("a name is a pattern")
        .test(near);
    if is_drawn && !js_regex!(r#"securityLevel\s*:\s*["'`](?:loose|sandbox)"#).test(source) {
        return Some(vec![Written { value: None, at }]);
    }
    let Some(declared) =
        dynamic(&format!(r"(?:\b(?:const|let|var)\s+|,\s*){own}\s*(?::[^=;\n,]+)?=(?![=>])"), "g").expect("a name is a pattern").match_all(before).last()
    else {
        return parameter_values(source, before, name);
    };
    let mut values = vec![Written { value: Some(value_at(source, declared.end())?), at: declared.start() }];
    let assigned = dynamic(&format!(r"(?<![\w$.]){own}\s*\+?=(?![=>])"), "g").expect("a name is a pattern");
    let mut from = declared.end();
    while let Some(found) = assigned.exec(before, from) {
        values.push(Written { value: Some(value_at(source, found.end())?), at: found.start() });
        from = found.end();
    }
    Some(values)
}

/// What the calls give for a parameter of the function that is declared last before a place and has one of this name.
// port: src/extractors/plugins/javascript/html-escapes.ts#parameterArguments@8b7a5536c6aa
fn parameter_values<'t>(source: &'t str, before: &str, name: &str) -> Option<Vec<Written<'t>>> {
    let functions = js_regex!(r"(?:\bfunction\s+([A-Za-z_$][\w$]*)\s*|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?)\(", "g");
    let heads: Vec<_> = functions.match_all(before).collect();
    let in_brackets = |open: usize| listed(part(source, open + 1, behind(source, open) - 1));
    let (function, open, place) = heads.iter().rev().find_map(|head| {
        let open = head.end() - 1;
        let place = in_brackets(open).iter().position(|param| js_regex!(r"^[A-Za-z_$][\w$]*").exec(*param, 0).is_some_and(|own| own.as_str() == name))?;
        Some((head.first_of(1..=2)?, open, place))
    })?;
    let mut values = Vec::new();
    for call in dynamic(&format!(r"(?<![\w$.]){}\s*\(", escape(function)), "g").expect("a name is a pattern").match_all(source) {
        let at = call.end() - 1;
        if at != open {
            values.push(Written { value: Some(in_brackets(at).get(place).copied()?), at });
        }
    }
    (!values.is_empty()).then_some(values)
}

/// What a file gives a member of any object: `tip: value` and `.tip = value`. A type is no value.
// port: src/extractors/plugins/javascript/html-escapes.ts#memberValues@f173535fe6e1
// port: src/extractors/plugins/javascript/html-escapes.ts#TYPE_WORD@d2341f7309ae
fn member_values<'t>(source: &'t str, member: &str) -> Option<Vec<Written<'t>>> {
    let own = escape(member);
    let mut values = Vec::new();
    for found in dynamic(&format!(r"(?:(?<![\w$.?]){own}\s*:(?!:)|\.{own}\s*=(?!=))\s*"), "g").expect("a name is a pattern").match_all(source) {
        let value = value_at(source, found.end())?;
        if !js_regex!(r"^(?:string|number|boolean|unknown|any|null|undefined|never|object)\b").test(value) {
            values.push(Written { value: Some(value), at: found.start() });
        }
    }
    (!values.is_empty()).then_some(values)
}

/// A page that is given markup of which every value is escaped has a small finding.
// port: src/extractors/plugins/javascript/html-escapes.ts#judgeHtmlAssignment@fbecebe182f9
pub fn judge_html_assignment(source: &str, at: usize) -> Option<Judgement> {
    let value = right_side(source, at).filter(|value| !value.is_empty())?;
    let judge = Judge { source, locals: Locals::default(), holes: 0, followed: LookupSet::new(), steps: Vec::new() };
    judge.holes_of(value, at).filter(|holes| *holes > 0)?;
    Some(Judgement {
        severity: Some(SecuritySeverity::Low),
        message: Some(
            "innerHTML assignment whose every interpolated value passes an escaper or a number conversion. Check the escaper suits where the value lands (an attribute needs quotes escaped too)."
                .to_string(),
        ),
        ..Judgement::default()
    })
}

/// A shell that runs a command of which all is written in the call is none: `spawn("npm", ["run", "dev"], { shell: true })`.
// port: src/extractors/plugins/javascript/html-escapes.ts#judgeLiteralShellCommand@89ced014c9aa
pub fn judge_literal_shell_command(source: &str, at: usize) -> Option<Judgement> {
    let open = at + source[at..].find('(')?;
    let given = listed(part(source, open + 1, behind(source, open) - 1));
    let [command, list, ..] = given[..] else { return None };
    let is_written = |value: &&str| is_string(value) || is_template(value) && !value.contains("${");
    (is_string(command) && list.starts_with('[') && spans(list) && listed(unquoted(list)).iter().all(is_written))
        .then(|| Judgement { drop: true, ..Judgement::default() })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether the last page that is written in a text gets markup of which all is escaped.
    fn is_escaped(source: &str) -> bool {
        judge_html_assignment(source, source.rfind("innerHTML").expect("a page is written")).is_some()
    }

    fn is_written(source: &str) -> bool {
        judge_literal_shell_command(source, source.find("spawn").expect("a process starts")).is_some()
    }

    #[test]
    fn a_page_of_escaped_values_is_known() {
        for safe in [
            "el.innerHTML = '<b>' + escapeHtml(name) + '</b>';",
            "el.innerHTML = `<p>${DOMPurify.sanitize(bio)}</p>`;",
            "el.innerHTML = `<ul>${squad.map((p) => `<li>${esc(p.name)}</li>`).join('')}</ul>`;",
            "el.innerHTML = '<i>' + (goals > 3 ? '<b>' + Number(goals) + '</b>' : '')",
            "el.innerHTML = `${squad.length} of ${fmt(Number(max), 11)} in ${KIT.colours} ${price.toFixed(2)} ${-3.5}`;",
            "el.innerHTML = clubs\n  .map((club) => { const name = esc(club.name); return `<li>${name}</li>`; })\n  .join('');",
            "el.innerHTML = clubs.map(async function (club) { return '<b>' + esc(club) + '</b>' });",
            "el.innerHTML = '<b>' +\n  esc(club)\nrender(club)",
            "el.innerHTML = `\\${${esc(a)}\\`🏆`;",
            "el.innerHTML = `${a?.b ?? 1 ? esc(a) : (b ? 1 : 2)}`;",
            "el.innerHTML = '🏆' + esc('é🏆'",
        ] {
            assert!(is_escaped(safe), "{safe}");
        }
    }

    #[test]
    fn one_value_that_is_not_escaped_is_enough() {
        for raw in [
            "el.innerHTML = '<b>' + escapeHtml(name) + '</b>' + note;",
            "el.innerHTML = '<b>static</b>';",
            "el.innerHTML = html;",
            "el.innerHTML = render(match);",
            "el.innerHTML = `<b>${esc(a) + b}</b>`;",
            "el.innerHTML = `<b>${el.getAttribute('score')}</b>`;",
            "el.innerHTML = `<b>${isHome ? esc(home) : away}</b>`;",
            "el.innerHTML = `<b>${esc(home)}</b>${",
            "el.innerHTML = clubs.map((club) => { return; });",
            "el.innerHTML = clubs.map((club) => { const name = name; return '<b>' + esc(club) + name; });",
            "el.innerHTML",
            "el.innerHTML =\n",
        ] {
            assert!(!is_escaped(raw), "{raw}");
        }
    }

    #[test]
    fn a_name_is_what_the_file_writes_into_it_before() {
        let card = |row: &str| {
            format!("const show = (d) => {{\n  let html = `<b>${{esc(d.name)}}</b>`;\n  html += {row};\n  el.innerHTML = html;\n  html = d.raw;\n}};")
        };
        assert!(is_escaped(&card("`<i>${esc(d.coach)}</i>`")));
        assert!(!is_escaped(&card("`<i>${d.coach}</i>`")));
        assert!(is_escaped("const clubs = 3,\n  goals = rows.filter((r) => r.goal).length;\nel.innerHTML = '<b>' + goals;"));
        // A name that is read twice at one place is followed once.
        assert!(!is_escaped("const html = html + 1;\nel.innerHTML = html;"));
        let given = |second: &str| format!("function show(ev, html) {{\n  el.innerHTML = html;\n}}\nshow(1, `<b>${{esc(name)}}</b>`);\nshow(2{second});");
        assert!(is_escaped(&given(", `<i>${esc(coach)}</i>`")));
        assert!(!is_escaped(&given(", coach.bio")));
        assert!(!is_escaped(&given("")));
        assert!(!is_escaped("function show(html) { el.innerHTML = html; }"));
        let member = |second: &str| {
            format!("interface Row {{ tip: string }}\nrows.push({{ tip: `<b>${{esc(name)}}</b>` }});\nrow.tip = {second};\nel.innerHTML = row.tip;")
        };
        assert!(is_escaped(&member("'<b>' + Number(goals)")));
        assert!(!is_escaped(&member("player.bio")));
    }

    #[test]
    fn a_drawing_is_sanitized_unless_the_file_turns_that_off() {
        let draw = |level: &str| {
            format!("mermaid.initialize({{ securityLevel: '{level}' }});\nmermaid.render('lineup', text).then(({{ svg }}) => {{ el.innerHTML = svg; }});")
        };
        assert!(is_escaped(&draw("strict")));
        assert!(!is_escaped(&draw("loose")));
        assert!(is_escaped("const { svg } = await mermaid.render('lineup', text);\nel.innerHTML = svg;"));
    }

    #[test]
    fn a_long_statement_is_not_read() {
        let long = |count: usize| format!("el.innerHTML = '{}' + esc(club);\nend();", "é".repeat(count));
        assert!(is_escaped(&long(5970)));
        assert!(!is_escaped(&long(6000)));
    }

    #[test]
    fn a_shell_that_is_handed_what_is_written_is_harmless() {
        assert!(is_written(r#"spawn("npm", ["run", `dev`], { shell: true })"#));
        assert!(is_written(r#"spawn("npm", [], { shell: true })"#));
        for open in [
            r#"spawn("npm", ["run", task])"#,
            r#"spawn(tool, ["run"])"#,
            r#"spawn("npm", ["run", `${task}`])"#,
            r#"spawn("npm")"#,
            r#"spawn("npm", list)"#,
            "spawn",
        ] {
            assert!(!is_written(open), "{open}");
        }
    }

    #[test]
    fn what_is_deep_ends() {
        let deep = 20_000;
        let nested = format!("{}1{}", "`${(".repeat(deep), ")}`".repeat(deep));
        assert_eq!(behind(&nested, 0), nested.len());
        let deep = 700;
        for (open, close) in [("`${", "}`"), ("[", "]"), ("a ? 1 : ", ""), ("`${(", "")] {
            is_escaped(&format!("el.innerHTML = {}esc(a){};", open.repeat(deep), close.repeat(deep)));
        }
    }

    #[test]
    fn a_text_that_ends_early_is_read() {
        for text in
            ["el.innerHTML = '\\", "el.innerHTML = `${esc(a)}\\", "el.innerHTML = (é", "el.innerHTML = `${🏆", "el.innerHTML = a + (`🏆", "x.innerHTML = [`é\\"]
        {
            is_escaped(text);
        }
    }
}
