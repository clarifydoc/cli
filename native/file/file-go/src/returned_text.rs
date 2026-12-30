//! A method that gives nothing but a string: `func (c *Club) Name() string { return "derby" }`.

use std::borrow::Cow;

use file_program::Function;
use js_regex::js_regex;

use crate::text::Text;

/// The string that a method without parameters gives, where all its body is one `return`.
///
// port: src/extractors/plugins/go/returned-strings.ts#withReturnedStrings@1edaf04ac2d4
// port: src/extractors/plugins/go/returned-strings.ts#RETURNS_STRING@65c4b3968566
pub fn returned_text<'t>(text: &Text<'t>, method: &Function) -> Option<Cow<'t, str>> {
    if !method.params.is_empty() || method.end_line == 0 || method.end_line.saturating_sub(method.line) > 4 {
        return None;
    }
    let body = text.forms.rows(text.forms.text, method.line as usize - 1, method.end_line as usize);
    if !body.contains("return") {
        return None;
    }
    let found = js_regex!(r#"^[^{]*\{\s*return\s+(?:"((?:[^"\\\n]|\\.)*)"|`([^`]*)`)\s*\}[^\S\n]*(?:\/\/[^\n]*)?$"#).exec(body, 0)?;
    found.get(2).map(Cow::Borrowed).or_else(|| unescaped(found.get(1)?))
}

/// The text of a string with escapes. None where it has one that is not read here.
///
// port: src/extractors/plugins/go/returned-strings.ts#unescaped@4d2c440db690
// port: src/extractors/plugins/go/returned-strings.ts#ESCAPES@c395a8a1e1ff
fn unescaped(text: &str) -> Option<Cow<'_, str>> {
    if !text.contains('\\') {
        return Some(Cow::Borrowed(text));
    }
    let mut out = String::with_capacity(text.len());
    let mut rest = text.chars();
    while let Some(ch) = rest.next() {
        out.push(if ch != '\\' {
            ch
        } else {
            match rest.next()? {
                'n' => '\n',
                't' => '\t',
                'r' => '\r',
                other @ ('"' | '\\') => other,
                _ => return None,
            }
        });
    }
    Some(Cow::Owned(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    #[test]
    fn a_method_gives_a_string() {
        let read = |source: &str| with_text(source, |text| returned_text(text, &Function::new("Name", 1, text.count() as u32)).map(Cow::into_owned));
        assert_eq!(read("func (c *Club) Name() string { return \"derby\" } // a"), Some("derby".into()));
        assert_eq!(read("func (c *Club) Name() string {\n\treturn `a\nb`\n}"), Some("a\nb".into()));
        assert_eq!(read("func (c *Club) Name() string { return \"a\\t\\\"b\\\\\" }"), Some("a\t\"b\\".into()));
        for none in [
            "func (c *Club) Name() string { return c.name }",
            "func (c *Club) Name() string { return \"\\x41\" }",
            "func (c *Club) Name() string { // a\n return \"b\"\n}",
            "() {\n\n\n\n return \"a\"\n}",
        ] {
            assert_eq!(read(none), None, "{none}");
        }
    }
}
