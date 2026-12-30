//! What a body says of the type of a name that it declares without one: the element of a collection, what comes of a channel,
//! what an assertion says. Types are read as they are written in the file.

use std::borrow::Cow;

use file_program::{Call, Function};
use js_regex::{column, js_regex, Match};
use lookup::{LookupMap, LookupSet};
use model::{trim, trim_start};

use crate::initializer::{without_end, Constructors};
use crate::syntax::{closing, is_type_keyword};
use crate::text::Text;

/// What the file says of types.
#[derive(Default)]
pub struct Env<'t> {
    /// The types of the fields by their names, by the name of their owner.
    pub fields: LookupMap<Cow<'t, str>, LookupMap<Cow<'t, str>, Cow<'t, str>>>,
    pub variables: LookupMap<&'t str, Cow<'t, str>>,
    /// What the functions of the file give.
    pub results: Constructors<'t>,
}

/// What a name of a body stands for: a type as it is written.
pub type TypeOf<'r, 't> = &'r dyn Fn(&str) -> Option<Cow<'t, str>>;

/// Whether a type is one with a name that can have members: `Club`, `*Club`, `model.Club`.
///
// port: src/extractors/plugins/go/element-types.ts#namesGoType@ee8f11b0334a
// port: src/extractors/plugins/go/element-types.ts#BUILTIN_TYPES@8f9072932cde
pub fn names_type(of: &str) -> bool {
    let of = trim(of);
    let of = of.strip_prefix('*').unwrap_or(of);
    js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(of)
        && !is_type_keyword(of.rsplit('.').next().unwrap_or_default())
        && (of == "comparable" || !crate::initializer::is_predeclared(of))
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    Slice,
    Map,
    Channel,
}

/// A collection and what it holds.
#[derive(Debug, PartialEq)]
pub struct Collection<'x> {
    pub kind: Kind,
    /// The type of the element, as it is written.
    pub value: &'x str,
}

/// `[]Club`, `[3]Club`, `map[string]*Club`, `chan Club`, behind one pointer.
///
// port: src/extractors/plugins/go/element-types.ts#goCollection@a4ec3e002774
// port: src/extractors/plugins/go/element-types.ts#element@d01c8d7acd65
pub fn collection(of: &str) -> Option<Collection<'_>> {
    let of = trim(of);
    let of = of.strip_prefix('*').unwrap_or(of);
    let (kind, value) = if let Some(value) = js_regex!(r"^\[\s*(?:\d+|\.\.\.)?\s*\]\s*(.+)$").first_group(of) {
        (Kind::Slice, value)
    } else if of.starts_with("map[") {
        (Kind::Map, &of[closing(of, 3)? + 1..])
    } else {
        (Kind::Channel, js_regex!(r"^(?:<-\s*)?chan\s*(?:<-\s*)?(.+)$").first_group(of)?)
    };
    let value = trim(value);
    names_type(value).then_some(Collection { kind, value })
}

/// The type of a literal or of a `make` that builds a collection.
///
// port: src/extractors/plugins/go/element-types.ts#collectionBuilt@18771f1f9abc
pub fn collection_built(value: &str) -> Option<&str> {
    let text = without_end(value);
    let text = text.strip_prefix('&').unwrap_or(text);
    if let Some(made) = js_regex!(r"^make\s*\(").exec(text, 0) {
        let close = closing(text, made.end() - 1).filter(|close| close + 1 == text.len())?;
        let of = trim(first_argument(&text[made.end()..close]));
        return collection(of).map(|_| of);
    }
    let open = literal_open(text)?;
    let of = trim(&text[..open]);
    (collection(of).is_some() && closing(text, open)? + 1 == text.len()).then_some(of)
}

/// What stands before the first comma outside of brackets.
///
// port: src/extractors/plugins/shared/text-scan.ts#splitTopLevelCommas@ac97dae92c4b
fn first_argument(text: &str) -> &str {
    let mut depth = 0i32;
    let end = text.bytes().position(|byte| {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            _ => {}
        }
        byte == b',' && depth == 0
    });
    &text[..end.unwrap_or(text.len())]
}

/// Where the brace of a literal stands that a type of a collection begins.
///
// port: src/extractors/plugins/go/element-types.ts#literalOpen@186a3fbd7ca0
fn literal_open(text: &str) -> Option<usize> {
    if !js_regex!(r"^(?:\[|map\s*\[)").test(text) {
        return None;
    }
    let mut depth = 0i32;
    for (at, byte) in text.bytes().enumerate() {
        match byte {
            b'[' => depth += 1,
            b']' => depth -= 1,
            b'{' if depth == 0 => return Some(at),
            b'(' | b')' | b'=' => return None,
            _ => {}
        }
    }
    None
}

/// The type that a literal `Club{…}` or `&Club{…}` builds.
///
// port: src/extractors/plugins/go/element-types.ts#structLiteralType@953391a5a9d0
pub fn literal_type(expression: &str) -> Option<&str> {
    let text = without_end(expression);
    let found = js_regex!(r"^(&?)\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{").exec(text, 0)?;
    let name = found.get(2).filter(|name| names_type(name))?;
    (closing(text, found.end() - 1)? + 1 == text.len()).then_some(name)
}

/// The type of an expression as far as the file states it: a chain of fields, an element, a call of a function of the file, a
/// collection that is built there.
///
// port: src/extractors/plugins/go/element-types.ts#goExprType@f728584316a5
pub fn expression_type<'t>(expression: &'t str, env: &Env<'t>, type_of: TypeOf<'_, 't>) -> Option<Cow<'t, str>> {
    let text = without_end(expression);
    if text.is_empty() {
        return None;
    }
    if let Some(built) = collection_built(text) {
        return Some(built.into());
    }
    if text.ends_with(']') {
        let open = opening_bracket(text).filter(|open| *open > 0)?;
        let base = expression_type(&text[..open], env, type_of)?;
        return element_of(&base).filter(|(kind, _)| *kind != Kind::Channel).map(|(_, value)| value);
    }
    if let Some(call) = js_regex!(r"^([A-Za-z_]\w*)\s*\(").exec(text, 0) {
        let results = env.results.get(call.get(1)?).filter(|results| results.len() == 1);
        return if closing(text, call.end() - 1)? + 1 == text.len() { results?[0].clone() } else { None };
    }
    let text = js_regex!(r"^\(\s*(.*?)\s*\)$").first_group(text).unwrap_or(text);
    if !js_regex!(r"^[A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*$").test(text) {
        return None;
    }
    let mut parts = text.split('.').map(trim);
    let mut of = type_of(parts.next()?);
    for field in parts {
        let owner = of.filter(|of| !of.is_empty())?;
        let owner = trim(&owner);
        let owner = owner.strip_prefix('*').unwrap_or(owner).rsplit('.').next()?;
        of = env.fields.get(owner).and_then(|fields| fields.get(field)).cloned();
    }
    of
}

/// The kind of a collection, and its element as a text of its own.
pub fn element_of<'t>(of: &Cow<'t, str>) -> Option<(Kind, Cow<'t, str>)> {
    match of {
        Cow::Borrowed(of) => collection(of).map(|collection| (collection.kind, collection.value.into())),
        Cow::Owned(of) => collection(of).map(|collection| (collection.kind, collection.value.to_string().into())),
    }
}

/// Where the bracket opens that the last `]` closes.
///
// port: src/extractors/plugins/go/element-types.ts#openingBracket@f847daf0eff9
pub fn opening_bracket(text: &str) -> Option<usize> {
    let mut depth = 0i32;
    text.bytes().enumerate().rev().find_map(|(at, byte)| {
        match byte {
            b']' => depth += 1,
            b'[' => {
                depth -= 1;
                return (depth == 0).then_some(at);
            }
            _ => {}
        }
        None
    })
}

/// The type of a value that no sign of a collection spells: it can be one with a name.
///
// port: src/extractors/plugins/go/element-types.ts#namedGoType@579d0c98eec8
pub fn named_type<'t>(of: &Cow<'t, str>) -> Option<Cow<'t, str>> {
    let bare = |of: &str| {
        let start = of.len() - trim_start(of).len();
        let name = trim(of);
        let from = start + usize::from(name.starts_with('*'));
        names_type(&of[from..start + name.len()]).then_some(from..start + name.len())
    };
    bare(of).map(|part| crate::initializer::cut(of, part))
}

/// The type of what a value is taken from: `clubs[0]` or `<-feed`, where that is one with a name.
///
// port: src/extractors/plugins/go/element-types.ts#elementHolderType@3c9585d6ad19
pub fn holder_type<'t>(value: &'t str, env: &Env<'t>, type_of: TypeOf<'_, 't>) -> Option<Cow<'t, str>> {
    let text = without_end(value);
    if let Some(channel) = text.strip_prefix("<-") {
        return named_type(&expression_type(channel, env, type_of)?);
    }
    if !text.ends_with(']') || js_regex!(r"^\[|^map\s*\[").test(text) {
        return None;
    }
    let open = opening_bracket(text).filter(|open| *open > 0)?;
    let inner = trim(&text[open + 1..text.len() - 1]);
    if inner.is_empty() || inner.contains(':') {
        return None;
    }
    named_type(&expression_type(&text[..open], env, type_of)?)
}

/// The type of an element (`clubs[0]`), of what comes of a channel (`<-feed`), or of an assertion (`x.(*Club)`).
///
// port: src/extractors/plugins/go/element-types.ts#goElementInit@4e3d11f41ec9
pub fn element_type<'t>(value: &'t str, env: &Env<'t>, type_of: TypeOf<'_, 't>) -> Option<Cow<'t, str>> {
    let text = without_end(value);
    if let Some(channel) = text.strip_prefix("<-") {
        return element_of(&expression_type(channel, env, type_of)?).filter(|(kind, _)| *kind == Kind::Channel).map(|(_, value)| value);
    }
    if let Some(found) = js_regex!(r"\.\(\s*([^()]+?)\s*\)$").exec(text, 0).filter(|found| found.get(1) != Some("type")) {
        let head = &text[..found.start()];
        return found.get(1).filter(|of| js_regex!(r#"^[\w.\[\]()*&"' ]+$"#).test(head) && names_type(of)).map(Cow::Borrowed);
    }
    if text.ends_with(']') && !js_regex!(r"^\[|^map\s*\[").test(text) {
        return expression_type(text, env, type_of).filter(|of| names_type(of));
    }
    None
}

/// How many lines a literal can go on for where its method is called behind it.
// port: src/extractors/plugins/go/element-types.ts#MAX_LITERAL_LINES@539d9e904e38
const MAX_LITERAL_LINES: usize = 60;

/// A call of a member of what no name spells.
struct Spelled<'t> {
    name: String,
    of: Cow<'t, str>,
    column: u32,
    line: u32,
}

/// Where a literal ends: the brace, the text that has it, and its line.
struct LiteralEnd<'t> {
    close: usize,
    text: Cow<'t, str>,
    line: usize,
}

/// `clubs[0].Promote()`, `(&Club{}).Promote()`, `Club{}.Promote()`, `new(Club).Promote()`, `(*Club)(nil).Promote()`: calls that
/// the tree gives no name. Where the file says the type of the receiver they go to the function's.
///
// port: src/extractors/plugins/go/element-types.ts#addExpressionReceiverCalls@1a230635463b
#[inline(never)]
pub fn add_expression_calls<'t>(function: &mut Function<'t>, text: &Text<'t>, env: &Env<'t>, type_of: TypeOf<'_, 't>) {
    let mut known: Option<LookupSet<(u32, String)>> = None;
    let last = (function.end_line as usize).min(text.count());
    for row in function.line as usize - 1..last {
        let code = text.plain(row);
        let is_member = code.contains(").") || code.contains("].") || code.contains("}.");
        if !is_member && !model::trim_end(code).ends_with('{') {
            continue;
        }
        for call in spelled(text, row, last, env, type_of) {
            let known = known.get_or_insert_with(|| function.calls.iter().map(|call| (call.line, call.name.to_string())).collect());
            if known.insert((call.line, call.name.clone())) {
                let mut added = Call::new(call.name, call.line, call.column);
                added.facts_mut().receiver_type = Some(call.of);
                added.facts_mut().receiver_is_element = true;
                function.calls.push(added);
            }
        }
    }
}

fn spelled<'t>(text: &Text<'t>, row: usize, last: usize, env: &Env<'t>, type_of: TypeOf<'_, 't>) -> Vec<Spelled<'t>> {
    let code = text.plain(row);
    let mut found = Vec::new();
    let literal_end = |open: usize, spans: bool| -> Option<LiteralEnd<'t>> {
        if let Some(close) = closing(code, open) {
            return Some(LiteralEnd { close, text: code.into(), line: row });
        }
        if !spans {
            return None;
        }
        let mut whole = code.to_string();
        for more in row + 1..last.min(row + 1 + MAX_LITERAL_LINES) {
            whole.push('\n');
            whole.push_str(text.plain(more));
        }
        let close = closing(&whole, open)?;
        let line = row + whole[..close].matches('\n').count();
        Some(LiteralEnd { close, text: whole.into(), line })
    };
    let mut add = |of: Cow<'t, str>, name: String, at: &Match<'t>, line: usize| {
        found.push(Spelled { name, of, column: column(code, at.start()) as u32, line: line as u32 + 1 })
    };
    let member = |of: &str, name: &str| [of, ".", name].concat();
    if code.contains('{') {
        for literal in js_regex!(r"\(\s*&?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{", "g").match_all(code) {
            let Some(end) = literal_end(literal.end() - 1, true) else { continue };
            let after = js_regex!(r"^\s*\)\s*\.\s*([A-Za-z_]\w*)\s*\(").first_group(&end.text[end.close + 1..]);
            let (Some(after), Some(of)) = (after, literal.get(1)) else { continue };
            if names_type(of) && literal_type(&end.text[literal.start() + 1..=end.close]).is_some() {
                add(of.into(), member(of, after), &literal, end.line);
            }
        }
        for literal in js_regex!(r"(?<![\w.)\]])((?:[A-Za-z_]\w*\.)?[A-Z]\w*)\s*\{", "g").match_all(code) {
            let before = &code[..literal.start()];
            let before = &before[js_regex!(r"^\s*func\b[^{]*\{").exec(before, 0).map_or(0, |head| head.end())..];
            if js_regex!(r"^\s*(?:if|for|switch|func)\b").test(before) {
                continue;
            }
            let Some(end) = literal_end(literal.end() - 1, js_regex!(r"(?:[=(,:&]|\breturn)\s*$").test(before)) else { continue };
            let after = js_regex!(r"^\s*\.\s*([A-Za-z_]\w*)\s*\(").first_group(&end.text[end.close + 1..]);
            if let (Some(after), Some(of)) = (after, literal.get(1).filter(|of| names_type(of))) {
                add(of.into(), member(of, after), &literal, end.line);
            }
        }
    }
    let made = js_regex!(r"(?<![\w.])new\s*\(\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\)\s*\.\s*([A-Za-z_]\w*)\s*\(", "g");
    for call in made.match_all(code) {
        if let (Some(of), Some(name)) = (call.get(1).filter(|of| names_type(of)), call.get(2)) {
            add(of.into(), member(of, name), &call, row);
        }
    }
    let called = |open: usize| {
        let close = closing(code, open)?;
        Some((close, js_regex!(r"^\s*\.\s*([A-Za-z_]\w*)\s*\(").first_group(&code[close + 1..])?))
    };
    for cast in js_regex!(r"(?<![\w.)\]])\(\s*\*?\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\)\s*\(", "g").match_all(code) {
        let Some((_, after)) = called(cast.end() - 1) else { continue };
        let Some(of) = cast.get(1).filter(|of| names_type(of)) else { continue };
        // A name in brackets is a type only where it is written as one.
        if cast.as_str().contains('*') || js_regex!(r"^(?:[a-z_]\w*\.)?[A-Z]").test(of) {
            add(of.into(), member(of, after), &cast, row);
        }
    }
    if code.contains("].") || code.contains(']') {
        for head in js_regex!(r"(?<![\w.)\]])([A-Za-z_]\w*(?:\s*\.\s*[A-Za-z_]\w*)*)\s*\[", "g").match_all(code) {
            let Some((close, after)) = called(head.end() - 1) else { continue };
            let Some(of) = expression_type(&code[head.start()..=close], env, type_of).filter(|of| names_type(of)) else { continue };
            let name = [&crate::syntax::without_space(head.get(1).unwrap_or_default()), "[].", after].concat();
            add(of, name, &head, row);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn env<'t>() -> Env<'t> {
        let mut env = Env::default();
        env.fields.entry("League".into()).or_default().insert("clubs".into(), "[]*Club".into());
        env.fields.entry("League".into()).or_default().insert("cup".into(), "*Cup".into());
        env.fields.entry("Cup".into()).or_default().insert("feed".into(), "chan Match".into());
        env.results.insert("load".into(), vec![Some("map[string]Club".into())]);
        env
    }

    fn type_of<'t>(name: &str) -> Option<Cow<'t, str>> {
        match name {
            "l" => Some("*kit.League".into()),
            "clubs" => Some("Clubs".into()),
            _ => None,
        }
    }

    #[test]
    fn a_collection_has_its_element() {
        for (of, value) in [
            ("*[]Club", Some((Kind::Slice, "Club"))),
            ("[ 3 ] *kit.Club", Some((Kind::Slice, "*kit.Club"))),
            ("map[[2]int]*Club", Some((Kind::Map, "*Club"))),
            ("<-chan Club", Some((Kind::Channel, "Club"))),
            ("[]string", None),
            ("[][]Club", None),
            ("Club", None),
        ] {
            assert_eq!(collection(of).map(|of| (of.kind, of.value)), value, "{of}");
        }
        for (value, of) in [
            ("make(chan *Club, 4)", Some("chan *Club")),
            ("&[]Club{{}, {}};", Some("[]Club")),
            ("map[string]*Club{}", Some("map[string]*Club")),
            ("[]Club{}[0]", None),
            ("make([]Club, 1)[0]", None),
            ("[]func(a) Club{}", None),
        ] {
            assert_eq!(collection_built(value), of, "{value}");
        }
    }

    #[test]
    fn an_expression_has_its_type() {
        for (value, of) in [
            ("l.clubs", Some("[]*Club")),
            ("l.clubs[i]", Some("*Club")),
            ("(l.cup.feed)", Some("chan Match")),
            ("l.cup.feed[0]", None),
            ("load(a)", Some("map[string]Club")),
            ("load(a)[k]", Some("Club")),
            ("x.clubs", None),
            ("l", Some("*kit.League")),
            ("", None),
        ] {
            assert_eq!(expression_type(value, &env(), &type_of).as_deref(), of, "{value}");
        }
    }

    #[test]
    fn an_element_has_its_type() {
        for (value, element, holder) in [
            ("<-l.cup.feed", Some("Match"), None),
            ("l.clubs[0]", Some("*Club"), None),
            ("clubs[0]", None, Some("Clubs")),
            ("<-clubs", None, Some("Clubs")),
            ("clubs[1:]", None, None),
            ("x.y.(*Club)", Some("*Club"), None),
            ("x.(type)", None, None),
            ("[]Club{}[0]", None, None),
        ] {
            assert_eq!((element_type(value, &env(), &type_of).as_deref(), holder_type(value, &env(), &type_of).as_deref()), (element, holder), "{value}");
        }
    }

    #[test]
    fn a_receiver_without_a_name_is_told_by_its_type() {
        let source = "func f() { (&kit.Club{A: 1}).Kick(1); Club{}.Pass() }\n\tx := (&Club{\n\t\tA: 1,\n\t}).Goal()\n\tnew(Club).Run(); (*Club)(nil).Rest(); (club)(x).Not(); (Club)(x).Yes(); l . clubs[0].Win(); l.cup[1].No()\n\tif Club{}.Is() {\n é := \"漢\"; Club{}.Late()";
        let told = with_text(source, |text| {
            let mut function = Function::new("f", 1, 7);
            add_expression_calls(&mut function, text, &env(), &type_of);
            add_expression_calls(&mut function, text, &env(), &type_of);
            function.calls.iter().map(|call| format!("{}:{} {} {}", call.line, call.column, call.name, call.receiver_type().unwrap())).collect::<Vec<_>>()
        });
        let all = [
            "1:11 kit.Club.Kick kit.Club",
            "1:38 Club.Pass Club",
            "4:6 Club.Goal Club",
            "5:1 Club.Run Club",
            "5:18 Club.Rest Club",
            "5:56 Club.Yes Club",
            "5:73 l.clubs[].Win *Club",
            "7:11 Club.Late Club",
        ];
        assert_eq!(told, all);
    }
}
