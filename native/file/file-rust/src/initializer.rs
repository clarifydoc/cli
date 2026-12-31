//! What the value of a `let` says of the type of its name.

use js_regex::js_regex;
use model::{closing, trim, trim_end, Hidden};

/// The call that a name takes its value from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceCall {
    /// As it is written, with nothing in its strings.
    pub from: String,
    /// What it holds is taken out of the result: `?`, `.unwrap()`, `.expect(…)`.
    pub is_awaited: bool,
}

/// A value without the `;` that ends it.
///
// port: src/extractors/plugins/rust/locals.ts#statementText@136ed56f1182
fn statement_text(value: &str) -> &str {
    let text = trim(value);
    text.strip_suffix(';').map_or(text, trim_end)
}

/// The value without the call that takes it out of its result, if there is one.
fn taken_out(text: &str) -> Option<&str> {
    let end = js_regex!(r"(?:\?|\.unwrap\(\)|\.expect\([^()]*\))$").exec(text, 0)?;
    Some(trim(&text[..end.start()]))
}

/// The type that a value is plainly made of: `Club::new(…)`, `Club { … }`, `Arc::new(Club::default())`, `Html(body)`, `Squad`,
/// `Status::Active`.
///
// port: src/extractors/plugins/rust/locals.ts#initializerType@235ac6a77413
// port: src/extractors/plugins/rust/locals.ts#DEREF_WRAPPERS@4abefcafee6e
pub fn initializer_type(value: &str) -> Option<&str> {
    let text = statement_text(value);
    let text = trim(taken_out(text).unwrap_or(text));
    let text = js_regex!(r"^(?:std::(?:sync|rc)::|std::boxed::)?(?:Arc|Rc|Box)::new\((.*)\)$", "s").first_group(text).map_or(text, trim);
    // The value is the call alone: its list closes at the end, or goes on below.
    let made = js_regex!(r"^((?:[A-Za-z_]\w*::)*[A-Z]\w*)(?:::<[^>]*>)?::(?:new|default)\s*\((.*)$", "s").exec(text, 0);
    let literal = || js_regex!(r"^((?:[A-Za-z_]\w*::)*[A-Z]\w*)\s*\{(.*)$", "s").exec(text, 0);
    let tuple = || js_regex!(r"^((?:[a-z_]\w*::)*[A-Z]\w*)\s*\((.*)$", "s").exec(text, 0);
    let whole = |found: Option<js_regex::Match<'_>>, brackets| {
        let found = found?;
        closes_at_end(text, found.span(2)?.start - 1, brackets).then(|| found.span(1).map(|name| &text[name]))?
    };
    whole(made, "()")
        .or_else(|| whole(literal(), "{}"))
        .or_else(|| whole(tuple(), "()"))
        .or_else(|| js_regex!(r"^((?:[a-z_]\w*::)*[A-Z]\w*)(?:::[A-Z]\w*)?$").first_group(text))
}

/// Whether the bracket at `open` is closed at the end of the text, or not in it.
///
// port: src/extractors/plugins/rust/locals.ts#closesAtEndOrNever@4e4ce5fbb477
fn closes_at_end(text: &str, open: usize, brackets: &str) -> bool {
    closing(text, open, Hidden::NONE, brackets).is_none_or(|end| trim(&text[end + 1..]).is_empty())
}

/// The call that a value is: `load(id)?`, `repo.find(id).await?`, `Store::open(&path).unwrap()`. A borrow of the result
/// (`&mut open_garage()`) answers as the result.
///
// port: src/extractors/plugins/rust/locals.ts#initializerCall@9bedba3b50f2
pub fn initializer_call(value: &str) -> Option<SourceCall> {
    let text = statement_text(value);
    let text = &text[js_regex!(r"^&\s*(?:mut\s+)?").exec(text, 0).map_or(0, |borrow| borrow.end())..];
    let taken = taken_out(text);
    let text = taken.unwrap_or(text);
    let text = trim(text.strip_suffix(".await").unwrap_or(text));
    let call = js_regex!(r"^((?:[A-Za-z_]\w*(?:::<[^>]*>)?(?:::|\.))*[A-Za-z_]\w*)\s*\((.*)\)$", "s").exec(text, 0)?;
    let (name, arguments) = (call.get(1)?, call.get(2)?);
    if !closes_at_end(text, call.span(2)?.start - 1, "()") {
        return None;
    }
    // A name with a capital alone makes a value.
    if name.starts_with(|c: char| c.is_ascii_uppercase()) && !name.contains("::") && !name.contains('.') {
        return None;
    }
    let arguments = js_regex!(r#""\s*""#, "g").replace(arguments, "\"\"");
    Some(SourceCall { from: [name, "(", &arguments, ")"].concat(), is_awaited: taken.is_some() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_says_its_type() {
        for (value, of) in [
            ("Club::new(name);", Some("Club")),
            ("league::Club::default()?", Some("league::Club")),
            ("Club::<Kit>::new(", Some("Club")),
            ("Arc::new(league::Club::new(a, (b)))", Some("league::Club")),
            ("std::sync::Arc::new(Club { name })", Some("Club")),
            ("Club::new(a).name()", None),
            ("Club { name: a", Some("Club")),
            ("Club { name }.name", None),
            ("Html(body)", Some("Html")),
            ("Squad", Some("Squad")),
            ("Status::Active", Some("Status")),
            ("Club::open(a).expect(\"  \")", None),
            ("Club::new(a).expect(\"  \")", Some("Club")),
            ("club", None),
        ] {
            assert_eq!(initializer_type(value), of, "{value}");
        }
    }

    #[test]
    fn a_value_is_a_call() {
        let read = |value| initializer_call(value).map(|call| (call.from, call.is_awaited));
        let told = |from: &str, is_awaited| Some((from.to_string(), is_awaited));
        assert_eq!(read("load(id)?;"), told("load(id)", true));
        assert_eq!(read("repo.find( id ).await?"), told("repo.find( id )", true));
        assert_eq!(read("Store::open(\"   \", &b)"), told("Store::open(\"\", &b)", false));
        assert_eq!(read("&mut league::open(a)?"), told("league::open(a)", true));
        assert_eq!(read("& load(a)"), told("load(a)", false));
        assert_eq!(read("&mut club"), None);
        assert_eq!(read("load(a).then(b)"), None);
        assert_eq!(read("Html(body)"), None);
        assert_eq!(read("load!(a)"), None);
        assert_eq!(read("load(a"), None);
    }
}
