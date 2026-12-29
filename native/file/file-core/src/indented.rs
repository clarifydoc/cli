//! JSON with a value on each line, as `JSON.stringify(value, null, 2)` lays it out.

/// Lays out a finished JSON text. The text has no space outside its strings.
pub fn indented(json: &str) -> String {
    let mut out = String::with_capacity(json.len() * 2);
    let bytes = json.as_bytes();
    let mut depth = 0;
    let mut from = 0;
    let mut at = 0;
    while let Some(&byte) = bytes.get(at) {
        at += 1;
        match byte {
            b'"' => at = string_end(bytes, at),
            b'{' | b'[' => {
                if matches!(bytes.get(at), Some(b'}' | b']')) {
                    at += 1;
                    continue;
                }
                depth += 1;
                line(&mut out, &json[from..at], depth);
                from = at;
            }
            b'}' | b']' => {
                depth -= 1;
                line(&mut out, &json[from..at - 1], depth);
                from = at - 1;
            }
            b',' => {
                line(&mut out, &json[from..at], depth);
                from = at;
            }
            b':' => {
                out.push_str(&json[from..at]);
                out.push(' ');
                from = at;
            }
            _ => {}
        }
    }
    out.push_str(&json[from..]);
    out
}

/// The end of the string whose text begins at `at`, behind its quote.
fn string_end(json: &[u8], mut at: usize) -> usize {
    while let Some(&byte) = json.get(at) {
        at += match byte {
            b'"' => return at + 1,
            b'\\' => 2,
            _ => 1,
        };
    }
    at
}

/// Ends a line with `text` and begins the next one.
fn line(out: &mut String, text: &str, depth: usize) {
    out.push_str(text);
    out.push('\n');
    out.extend(std::iter::repeat_n("  ", depth));
}

#[cfg(test)]
mod tests {
    use super::indented;

    #[test]
    fn every_value_has_its_line() {
        let json = r#"{"club":"a:{b},\"c\\","bays":[1,[],{}],"kit":{"away":[null,true]},"none":{}}"#;
        let expected = "{\n  \"club\": \"a:{b},\\\"c\\\\\",\n  \"bays\": [\n    1,\n    [],\n    {}\n  ],\n  \"kit\": {\n    \"away\": [\n      null,\n      true\n    ]\n  },\n  \"none\": {}\n}";
        assert_eq!(indented(json), expected);
        assert_eq!(indented("[]"), "[]");
    }
}
