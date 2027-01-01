//! Calls whose first type argument is the type of a module: `load<typeof import("./club")>(id)`.

use file_core::File;
use js_regex::{js_regex, units};
use model::{first_units, is_word};

use crate::prepare::{then_finish, Outcome};
use crate::records::{Analysis, Import, Text};
use crate::shared::text_scan::LineStarts;

/// The grammar reads two comparisons there. A name in the same place reads as a type, so a name as long stands for each such
/// `import("…")`, and what it takes is put among the imports of the file again.
///
// port: src/extractors/plugins/javascript/import-type-args.ts#withImportTypeArgs@30091a15c4bc
pub fn with_import_type_args<'t>(prepared: Option<Outcome<'t>>, file: &File<'t>, language: &'static str) -> Option<Outcome<'t>> {
    let text = match &prepared {
        Some(Outcome::Read(prepared)) => &prepared.text,
        None => file.text,
        _ => return prepared,
    };
    if !can_have_one(text) {
        return prepared;
    }
    let (text, taken) = import_types_as_names(text);
    if taken.is_empty() {
        return prepared;
    }
    let mut outcome = then_finish(prepared, file, language, move |analysis, _| put_back(analysis, taken));
    if let Some(Outcome::Read(prepared)) = &mut outcome {
        prepared.text = text;
    }
    outcome
}

// port: src/extractors/plugins/javascript/import-type-args.ts#TRIGGER@57776af3eee5
fn can_have_one(text: &str) -> bool {
    text.contains("import") && js_regex!(r"<\s*(?:typeof\s+)?import\s*\(").test(text)
}

/// A module and the line that takes it.
struct Taken {
    source: String,
    line: u32,
}

/// The text with a name for each of them. The lines and the positions stay.
///
// port: src/extractors/plugins/javascript/import-type-args.ts#importTypeArgPreprocess@4d9bd721cd7a
// port: src/extractors/plugins/javascript/import-type-args.ts#OPENING@3ff352867609
// port: src/extractors/plugins/javascript/import-type-args.ts#IMPORT_TYPE@8ac7f98f2ca8
fn import_types_as_names(text: &str) -> (String, Vec<Taken>) {
    let lines = LineStarts::of(text);
    let mut names = Vec::new();
    let mut taken = Vec::new();
    for opening in js_regex!(r"[\w$)\]]\s*<\s*(?:typeof\s+)?import\s*\(", "g").match_all(text) {
        let open = opening.start() + opening.as_str().find('<').unwrap_or(0);
        let Some(close) = closing_angle(text, open) else { continue };
        if !js_regex!(r"^\s*\(").test(first_units(&text[close + 1..], 39)) {
            continue;
        }
        for import in js_regex!(r#"(import\s*\(\s*(["'`])([^"'`\n]*)\2\s*\))"#, "g").match_all(&text[open..=close]) {
            let start = open + import.start();
            if text[..start].ends_with(|sign| is_word(sign) || sign == '$' || sign == '.') {
                continue;
            }
            names.push(start..open + import.end());
            taken.push(Taken { source: import.get(3).unwrap_or_default().to_string(), line: lines.line(start) });
        }
    }
    // A list can stand in another one, and both have found what is in it.
    names.sort_by_key(|name| name.start);
    let mut written = String::with_capacity(text.len());
    let mut from = 0;
    for name in names.into_iter() {
        if name.start >= from {
            written.push_str(&text[from..name.start]);
            written.extend(std::iter::repeat_n('_', units(&text[name.clone()])));
            from = name.end;
        }
    }
    written.push_str(&text[from..]);
    (written, taken)
}

/// Where the list of type arguments ends that opens here. It is short, or it is none.
///
// port: src/extractors/plugins/javascript/import-type-args.ts#closingAngle@db7bdbcdfcef
fn closing_angle(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let end = open + first_units(&text[open..], 1000).len();
    let mut depth = 0;
    let mut at = open;
    while at < end {
        match bytes[at] {
            quote @ (b'"' | b'\'' | b'`') => {
                at += 1 + bytes[at + 1..].iter().position(|byte| *byte == quote)? + 1;
                continue;
            }
            b'<' | b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b'>' if bytes[at - 1] != b'=' => {
                depth -= 1;
                if depth == 0 {
                    return Some(at);
                }
            }
            b';' => return None,
            _ => {}
        }
        if depth <= 0 {
            return None;
        }
        at += 1;
    }
    None
}

/// Each stands before the first that is loaded on a later line.
fn put_back(analysis: &mut Analysis, taken: Vec<Taken>) {
    for Taken { source, line } in taken {
        let import = Import { source: Text::Owned(source), line, dynamic: true, ..Import::default() };
        let at = analysis.imports.iter().position(|other| other.dynamic && other.line > line);
        analysis.imports.insert(at.unwrap_or(analysis.imports.len()), import);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn read(text: &str) -> (String, Vec<String>) {
        let (text, taken) = import_types_as_names(text);
        (text, taken.into_iter().map(|taken| format!("{}:{}", taken.source, taken.line)).collect())
    }

    #[test]
    fn a_name_stands_for_the_type_of_a_module() {
        let (text, taken) = read("const a = load<typeof import(\"./club\")>(id);\npick<import('./é').Coach, Array<string>>()");
        assert_eq!(text, "const a = load<typeof ________________>(id);\npick<_____________.Coach, Array<string>>()");
        assert_eq!(taken, ["./club:1", "./é:2"]);
    }

    #[test]
    fn a_type_that_is_no_argument_of_a_call_stays() {
        for text in ["const a: Array<typeof import('./club')> = [];", "a <import('./club'); b>(c)", "load<typeof import(name)>(id)"] {
            assert_eq!(read(text), (text.to_string(), Vec::new()));
        }
    }

    #[test]
    fn a_list_in_a_list_is_read_once() {
        let (text, taken) = read("load<import('./club').Of, () => pick<import('./club')>()>(id)");
        assert_eq!(text, "load<________________.Of, () => pick<________________>()>(id)");
        assert_eq!(taken, ["./club:1", "./club:1", "./club:1"]);
    }
}
