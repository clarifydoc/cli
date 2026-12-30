//! What the right side of an assignment says: the type that it states, or the one call that it is.

use std::borrow::Cow;
use std::ops::Range;

use js_regex::js_regex;
use lookup::LookupMap;
use model::{split_top_level, trim, trim_start, Split};

use crate::syntax::{closing, is_type_keyword, without_space};

/// The functions of the file and the types of what they give. None for a type parameter: each call has its own.
pub type Constructors<'t> = LookupMap<Cow<'t, str>, Vec<Option<Cow<'t, str>>>>;

/// A part of a text, which is borrowed where the text is.
pub fn cut<'t>(text: &Cow<'t, str>, part: Range<usize>) -> Cow<'t, str> {
    match text {
        Cow::Borrowed(text) => Cow::Borrowed(&text[part]),
        Cow::Owned(text) => Cow::Owned(text[part].to_string()),
    }
}

/// A type without any blank.
pub fn spaceless<'t>(of: &Cow<'t, str>) -> Cow<'t, str> {
    match of {
        Cow::Borrowed(of) => without_space(of),
        Cow::Owned(of) => Cow::Owned(without_space(of).into_owned()),
    }
}

/// The names of a list with commas.
///
// port: src/extractors/plugins/go/locals.ts#splitNames@0784b5523f52
pub fn names_of(list: &str) -> Vec<&str> {
    list.split(',').map(trim).filter(|name| !name.is_empty()).collect()
}

/// The entries of a list between brackets.
pub fn listed(text: &str) -> Vec<&str> {
    split_top_level(text, Split { trim: true, drop_blank: true, ..Split::default() })
}

/// Without blanks around it, and without a semicolon at its end.
pub fn without_end(text: &str) -> &str {
    let text = trim(text);
    text.strip_suffix(';').unwrap_or(text)
}

/// The statements of a line: cut at a `;` outside of brackets, and at a `}` of a block that the line did not open.
///
// port: src/extractors/plugins/go/locals.ts#statements@add4e90d80a0
pub fn statements(line: &str) -> Vec<&str> {
    let mut all = Vec::new();
    let (mut depth, mut start) = (0u32, 0);
    for (at, byte) in line.bytes().enumerate() {
        match byte {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' if depth > 0 => depth -= 1,
            b')' | b']' | b'}' => {
                all.push(&line[start..at]);
                start = at + 1;
            }
            b';' if depth == 0 => {
                all.push(&line[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    all.push(&line[start..]);
    all.retain(|statement| !trim(statement).is_empty());
    all
}

/// Whether a type is one that Go has itself.
// port: src/extractors/plugins/go/locals.ts#GO_PREDECLARED_TYPES@43f2a855dfba
pub fn is_predeclared(name: &str) -> bool {
    const ALL: [&str; 22] = [
        "any",
        "bool",
        "byte",
        "comparable",
        "complex64",
        "complex128",
        "error",
        "float32",
        "float64",
        "int",
        "int8",
        "int16",
        "int32",
        "int64",
        "rune",
        "string",
        "uint",
        "uint8",
        "uint16",
        "uint32",
        "uint64",
        "uintptr",
    ];
    ALL.contains(&name)
}

/// Whether what stands in a bracket is written as a type (`int`, `*Club`, `pkg.Club`), and not as the place of an element.
///
// port: src/extractors/plugins/go/locals.ts#writtenAsType@f603eedc5331
pub fn is_written_type(part: &str) -> bool {
    let part = trim(part);
    let bare = &part[js_regex!(r"^(?:\*|\[\d*\])+").exec(part, 0).map_or(0, |found| found.end())..];
    bare.starts_with("map[") || js_regex!(r"^[A-Za-z_]\w*\.[A-Za-z_]\w*").test(bare) || is_predeclared(bare) || js_regex!(r"^[A-Z][\w]*(?:\[.*\])?$").test(bare)
}

/// `NewBox[int](x)` as `NewBox(x)`. What is no list of types stays: `handlers[k]()` is a call of an element.
///
// port: src/extractors/plugins/go/locals.ts#dropTypeArguments@a01b5422f1de
pub fn without_type_arguments(text: &str) -> Cow<'_, str> {
    let Some(head) = js_regex!(r"^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\[").exec(text, 0) else { return text.into() };
    let open = head.end() - 1;
    let Some(close) = closing(text, open).filter(|close| trim_start(&text[close + 1..]).starts_with('(')) else { return text.into() };
    let parts = listed(&text[open + 1..close]);
    if parts.is_empty() || !parts.iter().all(|part| is_written_type(part)) {
        return text.into();
    }
    [&text[..open], &text[close + 1..]].concat().into()
}

/// `repo.Find(id)` as `repo.Find()`, and `club.Address().City()` as it is: the whole of an expression is one call, or a
/// chain of them.
///
// port: src/extractors/plugins/go/locals.ts#singleCall@0b2cd6fc5bd8
pub fn single_call(value: &str) -> Option<String> {
    let text = without_end(value);
    // `(*c).Response()` calls the method of `c`.
    let text = js_regex!(r"^\(\s*\*\s*([A-Za-z_]\w*)\s*\)\.")
        .exec(text, 0)
        .map_or(Cow::Borrowed(text), |found| [found.get(1).unwrap_or_default(), ".", &text[found.end()..]].concat().into());
    let text = without_type_arguments(&text);
    let head = js_regex!(r"^([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*\(").exec(&*text, 0)?;
    let name = head.get(1)?;
    if is_type_keyword(name) || js_regex!(r"^(?:make|new|len|cap|append|string|int|float64|byte|rune)$").test(name) {
        return None;
    }
    let mut at = closing(&text, head.end() - 1)? + 1;
    let mut chain = [name, "()"].concat();
    while at < text.len() {
        let hop = js_regex!(r"^\.([A-Za-z_]\w*)(\s*\()?").exec(&text[at..], 0)?;
        at += hop.end();
        chain.push('.');
        chain.push_str(hop.get(1)?);
        if hop.get(2).is_some() {
            at = closing(&text, at - 1)? + 1;
            chain.push_str("()");
        }
    }
    Some(chain)
}

/// The type that an expression gives one of the names it stands for: `&Club{…}`, `new(Club)`, a call of a function of the file.
///
// port: src/extractors/plugins/go/locals.ts#initializerType@22ad95e1a721
pub fn initializer_type<'t>(value: &'t str, index: usize, count: usize, constructors: Option<&Constructors<'t>>) -> Option<Cow<'t, str>> {
    let text = without_type_arguments(without_end(value));
    if count == 1 {
        if let Some(literal) = js_regex!(r"^(&?)\s*([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?)\s*\{").exec(&*text, 0) {
            let name = literal.span(2)?;
            if !is_type_keyword(text[name.clone()].rsplit('.').next().unwrap_or_default()) {
                return Some(if literal.get(1) == Some("") { cut(&text, name) } else { ["*", &text[name]].concat().into() });
            }
        }
        if let Some(name) = js_regex!(r"^new\(\s*([A-Za-z_][\w.]*)\s*\)$").first_group(&*text).filter(|name| !is_type_keyword(name)) {
            return Some(["*", name].concat().into());
        }
    }
    let call = js_regex!(r"^([A-Za-z_]\w*)\s*\(").exec(&*text, 0)?;
    let results = constructors?.get(call.get(1)?)?;
    if closing(&text, call.end() - 1)? + 1 != text.len() || results.len() != count {
        return None;
    }
    results.get(index)?.clone()
}

/// `s.deps.repo`: a name stands for a field of a value. Only one that begins with a small letter is one.
///
// port: src/extractors/plugins/go/locals.ts#fieldAlias@e2d5314d9c15
pub fn field_alias(value: &str) -> Option<&str> {
    js_regex!(r"^\s*([a-z_]\w*(?:\.[A-Za-z_]\w*)+)\s*;?\s*$").first_group(value)
}

/// Whether a line assigns to a name (`q = x`, `a, q = f()`, `q += 1`), and does not declare it.
///
// port: src/extractors/plugins/go/locals.ts#assignsTo@5668bae283b2
pub fn assigns_to(line: &str, name: &str) -> bool {
    line.contains('=')
        && line.contains(name)
        && js_regex!(r"^[\s{};]*([\w\s,.*[\]]+?)\s*(?:[-+*/%&|^]|<<|>>|&\^)?=(?!=)")
            .first_group(line)
            .is_some_and(|left| left.split(',').any(|part| trim(part) == name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_statements_of_a_line() {
        assert_eq!(statements("a := f(b; c); d } e; ; }"), ["a := f(b; c)", " d ", " e"]);
        assert_eq!(statements("  "), [""; 0]);
    }

    #[test]
    fn a_list_of_types_goes_from_a_call() {
        for (text, without) in [
            ("NewBox[int](x)", "NewBox(x)"),
            ("kit.New[Club, *Player]()", "kit.New()"),
            ("clubs[k]()", "clubs[k]()"),
            ("clubs[0]()", "clubs[0]()"),
            ("Box[int]", "Box[int]"),
            ("a[[]Club](b)", "a(b)"),
            ("a[map[string]int] (b)", "a (b)"),
        ] {
            assert_eq!(without_type_arguments(text), without);
        }
    }

    #[test]
    fn one_call_is_an_expression() {
        for (text, call) in [
            (" repo.Find(id); ", Some("repo.Find()")),
            ("(*c).Response()", Some("c.Response()")),
            ("club.Address( a ).City()", Some("club.Address().City()")),
            ("club.Address().City", Some("club.Address().City")),
            ("a() + b()", None),
            ("make([]Club, 2)", None),
            ("NewBox[int](1)", Some("NewBox()")),
            ("func() {}", None),
            ("a(", None),
        ] {
            assert_eq!(single_call(text).as_deref(), call, "{text}");
        }
    }

    #[test]
    fn a_value_states_its_type() {
        let mut constructors = Constructors::new();
        constructors.insert("NewClub".into(), vec![Some("*Club".into()), None]);
        for (text, index, count, of) in [
            ("&kit.Club{A: 1}", 0, 1, Some("*kit.Club")),
            (" Club {}", 0, 1, Some("Club")),
            ("new( Club )", 0, 1, Some("*Club")),
            ("struct {}", 0, 1, None),
            ("Club{}, 1", 0, 2, None),
            ("NewClub(a)", 0, 2, Some("*Club")),
            ("NewClub(a)", 1, 2, None),
            ("NewClub(a)", 0, 1, None),
            ("NewClub(a).B()", 0, 2, None),
        ] {
            assert_eq!(initializer_type(text, index, count, Some(&constructors)).as_deref(), of, "{text}");
        }
    }

    #[test]
    fn an_assignment_is_no_declaration() {
        for (line, is) in [
            ("q = x", true),
            ("a, q = f()", true),
            ("q += 1", true),
            ("  }; q <<= 1", true),
            ("q := 1", false),
            ("q == 1", false),
            ("*q = 1", false),
            ("a.q = 1", false),
        ] {
            assert_eq!(assigns_to(line, "q"), is, "{line}");
        }
    }
}
