//! The signature of a function, read to its end over as many lines as it has.

use std::borrow::Cow;

use file_core::undecorated;
use file_program::{Forms, Param};
use js_regex::{built, dynamic, escape, js_regex, JsRegex};
use model::{is_space, trim, trim_start};

use crate::syntax::{closing, entries, names_entry, opens_type, result_types, NAME};
use crate::text::Text;

/// What a declaration says of its function, as it is written.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Signature<'x> {
    pub name: Cow<'x, str>,
    /// It has a receiver.
    pub is_method: bool,
    /// The type parameters that its receiver names, and those that it has itself.
    pub receiver_params: Cow<'x, str>,
    pub type_params: Cow<'x, str>,
    /// One for each entry of the list, on one line.
    pub params: Vec<Cow<'x, str>>,
    /// The list as it is written, with its line feeds.
    pub param_text: Cow<'x, str>,
    pub results: Vec<Cow<'x, str>>,
    /// How many line feeds stand before its end.
    pub breaks: usize,
}

impl Signature<'_> {
    fn into_owned<'y>(self) -> Signature<'y> {
        let own = |text: Cow<str>| Cow::Owned(text.into_owned());
        Signature {
            name: own(self.name),
            is_method: self.is_method,
            receiver_params: own(self.receiver_params),
            type_params: own(self.type_params),
            params: self.params.into_iter().map(own).collect(),
            param_text: own(self.param_text),
            results: self.results.into_iter().map(own).collect(),
            breaks: self.breaks,
        }
    }
}

/// The parameters and results of a signature.
type Lists<'x> = (Vec<Cow<'x, str>>, Cow<'x, str>, Vec<Cow<'x, str>>);

/// The text up to the `{` of the body, or to its end where it has none: without its comments, with its line feeds. `text`
/// goes on to the end of the file.
///
// port: src/extractors/plugins/go/signature.ts#declarationText@4616b3e78d70
// port: src/extractors/plugins/go/signature.ts#TYPE_BRACE@b91263aba116
fn declaration(text: &str) -> Cow<'_, str> {
    let bytes = text.as_bytes();
    // What is copied, where a comment is left out, and from where on nothing is copied yet.
    let (mut copy, mut from): (Option<String>, usize) = (None, 0);
    let (mut depth, mut comment, mut raw, mut start) = (0i32, false, false, 0);
    let end = 'text: loop {
        let end = text[start..].find('\n').map_or(text.len(), |at| start + at);
        let mut at = start;
        if comment {
            // The line feed before it stays.
            let close = text[start..end].find("*/").map(|close| start + close + 2);
            comment = close.is_none();
            at = close.unwrap_or(end);
            copy.get_or_insert_default().push_str(&text[from..start]);
            from = at;
        }
        let mut quote = None;
        while at < end {
            let byte = bytes[at];
            if raw || quote.is_some() {
                if quote.is_some() && byte == b'\\' {
                    at += 1;
                } else if raw && byte == b'`' || Some(byte) == quote {
                    raw = false;
                    quote = None;
                }
                at += 1;
                continue;
            }
            match byte {
                b'/' if bytes.get(at + 1) == Some(&b'/') => {
                    copy.get_or_insert_default().push_str(&text[from..at]);
                    from = end;
                    break;
                }
                b'/' if bytes.get(at + 1) == Some(&b'*') => {
                    let close = text[at + 2..end].find("*/").map(|close| at + 2 + close + 2);
                    let copy = copy.get_or_insert_default();
                    copy.push_str(&text[from..at]);
                    copy.push(' ');
                    comment = close.is_none();
                    at = close.unwrap_or(end);
                    from = at;
                    continue;
                }
                b'`' => raw = true,
                b'"' | b'\'' => quote = Some(byte),
                b'(' | b'[' => depth += 1,
                b')' | b']' | b'}' => depth -= 1,
                b'{' => {
                    if depth <= 0 && !is_type_brace(copy.as_deref().unwrap_or_default(), &text[from..at]) {
                        break 'text at;
                    }
                    depth += 1;
                }
                b';' if depth <= 0 => break 'text at,
                _ => {}
            }
            at += 1;
        }
        if end == text.len() {
            break end;
        }
        start = end + 1;
        // A line that begins a declaration of its own: a list that is still open there is no code.
        // port: src/extractors/plugins/go/signature.ts#NEXT_DECLARATION@6f802c32ecd5
        let line = text[start..].split('\n').next().unwrap_or_default();
        let is_next = || js_regex!(r"^(?:func\s+[\w(]|type\s+\w|(?:var|const|import)\b|package\s+\w)").test(line);
        if !comment && !raw && (depth <= 0 || is_next()) {
            break end;
        }
    };
    match copy {
        None => text[..end].into(),
        Some(mut copy) => {
            copy.push_str(&text[from.min(end)..end]);
            copy.into()
        }
    }
}

/// Whether a `{` belongs to a type, by the 24 UTF-16 units before it: those of `text` and before them those of `copy`.
fn is_type_brace(copy: &str, text: &str) -> bool {
    const SEEN: usize = 24;
    let last = |text: &str, count: usize| {
        let mut left = count;
        let kept = text.chars().rev().take_while(|c| {
            let fits = c.len_utf16() <= left;
            left = if fits { left - c.len_utf16() } else { 0 };
            fits
        });
        let kept: usize = kept.map(char::len_utf8).sum();
        (text.len() - kept, left)
    };
    let (at, left) = last(text, SEEN);
    if copy.is_empty() || left == 0 {
        return opens_type(&text[at..]);
    }
    opens_type(&[&copy[last(copy, left).0..], text].concat())
}

fn on_one_line(text: &str) -> Cow<'_, str> {
    if text.contains('\n') {
        js_regex!(r"\s*\n\s*", "g").replace(text, " ").into()
    } else {
        text.into()
    }
}

// port: src/extractors/plugins/go/signature.ts#listsAt@9a59cccd9b99
// port: src/extractors/plugins/go/signature.ts#entries@a633627fb2b9
// port: src/extractors/plugins/go/signature.ts#onOneLine@79f059529f21
fn lists_at(text: &str, open: usize) -> Option<Lists<'_>> {
    let close = closing(text, open)?;
    let params = &text[open + 1..close];
    let on_lines = entries(params).into_iter().filter(|entry| !entry.is_empty()).map(on_one_line).collect();
    Some((on_lines, params.into(), result_types(&text[close + 1..]).into_iter().map(on_one_line).collect()))
}

/// Where the name or the receiver stands of a text that begins with a `func`.
///
// port: src/extractors/plugins/go/signature.ts#FUNC@d3bc0bac089a
fn behind_func(text: &str) -> Option<usize> {
    js_regex!(r"^\s*func\s+(?=[^\s[{])").exec(text, 0).map(|found| found.end())
}

// port: src/extractors/plugins/go/signature.ts#signatureFrom@3877db682fc9
// port: src/extractors/plugins/go/signature.ts#NAME@5418034fec12
fn read(text: &str) -> Option<Signature<'_>> {
    let mut at = behind_func(text)?;
    let is_method = text[at..].starts_with('(');
    let mut receiver_params = "";
    if is_method {
        let open = at;
        at = closing(text, at)? + 1;
        receiver_params = js_regex!(r"\[([^\]]*)\]").first_group(&text[open..at]).unwrap_or_default();
    }
    let found = built!(JsRegex::new(&[r"^\s*(", NAME, r")\s*"].concat(), "s")).exec(&text[at..], 0)?;
    let name = found.get(1)?;
    at += found.end();
    let mut type_params = "";
    if text[at..].starts_with('[') {
        let close = closing(text, at)?;
        type_params = &text[at + 1..close];
        at = text.len() - trim_start(&text[close + 1..]).len();
    }
    if !text[at..].starts_with('(') {
        return None;
    }
    let (params, param_text, results) = lists_at(text, at)?;
    let breaks = text.matches('\n').count();
    Some(Signature {
        name: name.into(),
        is_method,
        receiver_params: receiver_params.into(),
        type_params: type_params.into(),
        params,
        param_text,
        results,
        breaks,
    })
}

/// The signature whose `func` stands at a place of a line, or in a line behind it.
fn signature_from<'t>(forms: &Forms<'t>, row: usize, column: usize) -> Option<Signature<'t>> {
    match declaration(&forms.text[forms.start_of(row) + column..]) {
        Cow::Borrowed(text) => read(text),
        Cow::Owned(text) => read(&text).map(Signature::into_owned),
    }
}

/// The signature of the function that a line begins with.
pub fn first_of<'t>(forms: &Forms<'t>, row: usize) -> Option<Signature<'t>> {
    behind_func(forms.raw[row].text)?;
    signature_from(forms, row, 0)
}

/// The signature that a line declares: the one of `name` where the line has two. None: it declares no function, or the list
/// of its parameters never ends.
///
// port: src/extractors/plugins/go/signature.ts#goSignature@200dc71054e5
pub fn signature<'a, 't>(text: &'a Text<'t>, row: usize, name: Option<&str>) -> Option<Cow<'a, Signature<'t>>> {
    let line = text.raw(row);
    behind_func(line)?;
    let first = text.signatures.get(&row).map(Cow::Borrowed);
    let Some(name) = name.filter(|name| first.as_ref().is_none_or(|first| first.name != *name)) else { return first };
    let is_alone = line.find("func").is_none_or(|at| !line[at + 4..].contains("func"));
    if is_alone {
        return first;
    }
    let second = dynamic(&format!(r"\bfunc\s+(?:\([^()]*\)\s*)?{}\s*[[(]", escape(name)), "").ok()?;
    match second.exec(line, 0) {
        Some(found) => signature_from(text.forms, row, found.start()).map(Cow::Owned),
        None => first,
    }
}

/// The signature of the function whose name stands at a place of a line, or of the first one of the line.
///
// port: src/extractors/plugins/go/signature.ts#goSignatureNamedAt@85554dac334d
// port: src/extractors/plugins/go/signature.ts#BEFORE_NAME@6c4a686d6b3b
pub fn signature_named_at<'a, 't>(text: &'a Text<'t>, row: usize, name_at: Option<usize>) -> Option<Cow<'a, Signature<'t>>> {
    let line = text.raw(row);
    let start = name_at.and_then(|at| js_regex!(r"\bfunc\s+(?:\([^()]*\)\s*)?$").exec(&line[..at], 0)).map(|found| found.start());
    match start {
        Some(start) if start > 0 => signature_from(text.forms, row, start).map(Cow::Owned),
        _ => signature(text, row, None),
    }
}

/// The parameters of a function without a name whose `func` stands at a place of a line.
///
// port: src/extractors/plugins/go/signature.ts#goLiteralParamList@46ecfc4d8194
pub fn literal_params<'t>(forms: &Forms<'t>, row: usize, column: usize) -> Vec<Cow<'t, str>> {
    let read =
        |text: &str| text.find('(').and_then(|open| lists_at(text, open).map(|lists| lists.0.into_iter().map(|param| param.into_owned().into()).collect()));
    match declaration(&forms.text[forms.start_of(row) + column..]) {
        Cow::Borrowed(text) => text.find('(').and_then(|open| lists_at(text, open)).map(|lists| lists.0),
        Cow::Owned(text) => read(&text),
    }
    .unwrap_or_default()
}

/// The parameters and results of a method that an interface asks for. The text begins with its name.
///
// port: src/extractors/plugins/go/signature.ts#goMethodSpecLists@4eed1a48a9bc
pub fn method_lists<'y>(text: &str) -> (Vec<Cow<'y, str>>, Vec<Cow<'y, str>>) {
    let text = declaration(text);
    let own = |list: Vec<Cow<str>>| list.into_iter().map(|entry| Cow::Owned(entry.into_owned())).collect();
    text.find('(').and_then(|open| lists_at(&text, open)).map(|(params, _, results)| (own(params), own(results))).unwrap_or_default()
}

/// The result that a function stands for: the first one that is no error.
///
// port: src/extractors/plugins/go/signature.ts#goStatedResult@8b581f48d929
pub fn stated_result<'r, 'x>(results: &'r [Cow<'x, str>]) -> Option<&'r Cow<'x, str>> {
    results.iter().find(|of| undecorated(of) != "error").or(results.first())
}

/// The part of `text` that a function of the text finds in it.
pub fn part_of<'x>(text: &Cow<'x, str>, part: impl for<'a> Fn(&'a str) -> &'a str) -> Cow<'x, str> {
    match text {
        Cow::Borrowed(text) => part(text).into(),
        Cow::Owned(text) => part(text).to_string().into(),
    }
}

/// A parameter: its name, and its type without what makes it a list or a pointer.
///
// port: src/extractors/plugins/go/signature.ts#parseGoParam@a9aecc9c04af
pub fn param<'x>(written: &Cow<'x, str>) -> Option<Param<'x>> {
    let trimmed = trim(written);
    if trimmed.is_empty() {
        return None;
    }
    if !names_entry(trimmed) {
        return Some(Param { name: "_".into(), of: Some(part_of(written, undecorated)), ..Param::default() });
    }
    let name_ends = |text: &str| text.find(is_space).unwrap_or(text.len());
    let name = part_of(written, |text| {
        let text = trim(text);
        &text[..name_ends(text)]
    });
    let of = part_of(written, |text| {
        let text = trim(text);
        trim_start(&text[name_ends(text)..])
    });
    // Between two words of a type stands one blank.
    let is_plain = !of.contains(|c| c != ' ' && is_space(c)) && !of.contains("  ");
    let of = if is_plain { of } else { of.split(is_space).filter(|word| !word.is_empty()).collect::<Vec<_>>().join(" ").into() };
    Some(Param { name, of: Some(part_of(&of, undecorated)), ..Param::default() })
}

/// The parameters of a list: a name alone has the type that is said behind it.
///
// port: src/extractors/plugins/go/signature.ts#groupedParams@df74749b4fc9
// port: src/extractors/plugins/go/signature.ts#BARE_NAME@0dcf6bbc78af
pub fn grouped_params<'x>(written: &[Cow<'x, str>]) -> Vec<Param<'x>> {
    let mut params: Vec<Param> = written.iter().filter_map(param).collect();
    if params.len() != written.len() || !written.iter().any(|entry| names_entry(entry)) {
        return params;
    }
    let bare = built!(JsRegex::new(&[r"^", NAME, r"$"].concat(), "s"));
    let mut of = None;
    for (param, entry) in params.iter_mut().zip(written).rev() {
        if bare.test(trim(entry)) {
            *param = Param { name: part_of(entry, trim), of: of.clone(), ..Param::default() };
        } else {
            of.clone_from(&param.of);
        }
    }
    params
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(text: &str, name: Option<&str>) -> String {
        with_text(text, |text| match signature(text, 0, name) {
            Some(of) => format!(
                "{}{}[{}|{}]({}) ({}) +{}",
                of.name,
                if of.is_method { "*" } else { "" },
                of.receiver_params,
                of.type_params,
                of.params.join(" ; "),
                of.results.join(" ; "),
                of.breaks
            ),
            None => "none".into(),
        })
    }

    #[test]
    fn a_signature_is_read_to_its_end() {
        assert_eq!(told("func Kick(a, b *Club) error { goal(", None), "Kick[|](a ; b *Club) (error) +0");
        assert_eq!(told("func (s *Squad[Car]) Add(c Car) (*Car, error) {", None), "Add*[Car|](c Car) (*Car ; error) +0");
        assert_eq!(
            told("func Pick[T any, K comparable](\n\ta T, // the (first\n\tb /* a ) */ func(\n\t\tint) K,\n) interface{} {\n}", None),
            "Pick[|T any, K comparable](a T ; b   func( int) K) (interface{}) +4"
        );
        assert_eq!(told("func Ω(a struct{ B int `a:\"(\"` }) { x }", None), "Ω[|](a struct{ B int `a:\"(\"` }) () +0");
    }

    #[test]
    fn a_signature_that_never_ends_is_none() {
        assert_eq!(told("func Kick(a int,\nfunc Pass() {", None), "none");
        assert_eq!(told("func (a Club) {", None), "none");
        assert_eq!(told("func() {", None), "none");
        assert_eq!(told("var a = 1", None), "none");
        assert_eq!(told("func Kick()\n\nfunc Pass() {", None), "Kick[|]() () +0");
        assert_eq!(told("func Kick() /* a\nb */ int /* c", None), "Kick[|]() (int) +1");
    }

    #[test]
    fn the_second_of_a_line_is_found_by_its_name() {
        let line = "func Kick() {}; func (c Club) Pass(a int) string {}";
        assert_eq!(told(line, Some("Pass")), "Pass*[|](a int) (string) +0");
        assert_eq!(told(line, Some("Goal")), "Kick[|]() () +0");
        with_text(line, |text| {
            assert_eq!(signature_named_at(text, 0, line.find("Pass")).unwrap().name, "Pass");
            assert_eq!(signature_named_at(text, 0, None).unwrap().name, "Kick");
        });
    }

    #[test]
    fn the_brace_of_a_type_is_no_body() {
        assert_eq!(told("func Kick() interface{ A() } { b", None), "Kick[|]() (interface{ A() }) +0");
        assert_eq!(told(&format!("func Kick() struct{}{{ A int }} {{ b", " ".repeat(15)), None), format!("Kick[|]() (struct{}{{ A int }}) +0", " ".repeat(15)));
        assert_eq!(told(&format!("func Kick() struct{}{{ A int }} {{ b", " ".repeat(19)), None), "Kick[|]() (struct) +0");
        assert_eq!(told("func Kick() /**/ struct /**/ { A int } { b", None), "Kick[|]() (struct   { A int }) +0");
    }

    #[test]
    fn the_parameters_of_a_list() {
        let read = |list: &[&'static str]| {
            let list: Vec<Cow<str>> = list.iter().map(|entry| Cow::Borrowed(*entry)).collect();
            grouped_params(&list).into_iter().map(|p| format!("{} {}", p.name, p.of.as_deref().unwrap_or("-"))).collect::<Vec<_>>().join(", ")
        };
        assert_eq!(read(&["a", "b *Club", "ids []int"]), "a Club, b Club, ids int");
        assert_eq!(read(&["*Club", "int"]), "_ Club, _ int");
        assert_eq!(read(&["a map[string]  *Club", "b"]), "a Club, b -");
        assert_eq!(read(&["ch\tchan   int", "f func(a  int) error"]), "ch int, f func(a int) error");
    }
}
