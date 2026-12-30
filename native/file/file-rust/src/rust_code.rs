//! A file as one text, with the functions and the `impl` blocks in it: for what reads calls that can have several lines.

use std::borrow::Cow;

use file_program::Forms;
use js_regex::js_regex;
use model::trim;

use crate::params::{param, single_colon};
use crate::syntax::closing_in_code;

/// A function and where it stands in the text.
pub struct Written<'t> {
    pub name: &'t str,
    /// The place of its `fn`.
    pub at: usize,
    /// The places of the brackets of its body.
    pub from: usize,
    pub to: usize,
    /// The names of its parameters, and the types as they are written.
    params: Vec<(Cow<'t, str>, &'t str)>,
}

impl<'t> Written<'t> {
    /// The type of a parameter.
    pub fn param(&self, name: &str) -> Option<&'t str> {
        self.params.iter().find(|param| param.0 == name).map(|param| param.1)
    }
}

/// The type that a block `impl … { … }` is for, and the places of its brackets.
pub struct Implemented<'t> {
    pub of: &'t str,
    pub from: usize,
    pub to: usize,
}

/// The lines of a file with its functions and the types that they are for.
pub struct RustCode<'t> {
    pub forms: &'t Forms<'t>,
    pub functions: Vec<Written<'t>>,
    pub types: Vec<Implemented<'t>>,
}

impl<'t> RustCode<'t> {
    // port: src/extractors/plugins/rust/request-wrappers.ts#readRustCode@ecc9b4f26e45
    // port: src/extractors/plugins/rust/request-wrappers.ts#FN_RE@96bc500e265b
    // port: src/extractors/plugins/rust/request-wrappers.ts#IMPL_RE@647a863a8a41
    pub fn of(forms: &'t Forms<'t>) -> Self {
        let code = forms.code_text;
        let mut functions = Vec::new();
        for found in js_regex!(r"\bfn\s+([A-Za-z_]\w*)\s*(?:<[^{};()]*>)?\s*\(", "g").match_all(code) {
            let open = found.end() - 1;
            let Some(close) = closing_in_code(code, open) else { continue };
            // A `;` ends a declaration that has no body.
            let Some(from) = code[close..].find(['{', ';']).map(|at| close + at).filter(|at| code.as_bytes()[*at] == b'{') else { continue };
            let Some(to) = closing_in_code(code, from) else { continue };
            let mut params: Vec<(Cow<str>, &str)> = Vec::new();
            for written in spans(forms, open, close, true) {
                let Some(param) = param(written) else { continue };
                let of = trim(&written[single_colon(written).map_or(0, |at| at + 1)..]);
                match params.iter_mut().find(|before| before.0 == param.name) {
                    Some(before) => before.1 = of,
                    None => params.push((param.name, of)),
                }
            }
            functions.push(Written { name: found.get(1).unwrap_or_default(), at: found.start(), from, to, params });
        }
        let mut types = Vec::new();
        for found in js_regex!(r"\bimpl\b\s*(?:<[^{};]*?>)?\s*([^{};]+?)\s*(?:where\b[^{]*)?\{", "g").match_all(code) {
            let head = trim(found.get(1).unwrap_or_default());
            let target = js_regex!(r" for\s+(.+)$", "s").first_group(head).unwrap_or(head);
            let from = found.end() - 1;
            if let Some((of, to)) = type_name(target).zip(closing_in_code(code, from)) {
                types.push(Implemented { of, from, to });
            }
        }
        RustCode { forms, functions, types }
    }

    /// The innermost function whose body holds a place.
    ///
    // port: src/extractors/plugins/rust/request-wrappers.ts#fnAt@f32066e0ceaf
    pub fn function_at(&self, at: usize) -> Option<&Written<'t>> {
        Some(&self.functions[self.index_at(at)?])
    }

    /// The place of that function in the list.
    pub fn index_at(&self, at: usize) -> Option<usize> {
        let around = (0..self.functions.len()).filter(|index| self.functions[*index].from < at && at < self.functions[*index].to);
        around.reduce(|best, index| if self.functions[index].from > self.functions[best].from { index } else { best })
    }

    /// The type that the innermost `impl` block around a place is for.
    ///
    // port: src/extractors/plugins/rust/request-wrappers.ts#implAt@f82bd529daad
    pub fn type_at(&self, at: usize) -> Option<&'t str> {
        let around = self.types.iter().filter(|block| block.from < at && at < block.to);
        around.reduce(|best, block| if block.from > best.from { block } else { best }).map(|block| block.of)
    }

    /// The line of a place, from 1.
    ///
    // port: src/extractors/plugins/rust/request-wrappers.ts#lineAt@6a2063fbfdb7
    pub fn line_at(&self, at: usize) -> u32 {
        self.forms.row_of(at) as u32 + 1
    }

    /// The arguments between two brackets, trimmed.
    pub fn arguments(&self, open: usize, close: usize) -> Vec<&'t str> {
        spans(self.forms, open, close, false).into_iter().map(trim).collect()
    }
}

/// What stands between the commas of two brackets, as it is written. `angles`: a comma in `<…>` divides nothing.
fn spans<'t>(forms: &Forms<'t>, open: usize, close: usize, angles: bool) -> Vec<&'t str> {
    argument_spans(forms.text, forms.code_text, open, close, angles)
}

/// The same of a text and of its code, where the strings are blank.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#argSpans@6b57b0191572
pub fn argument_spans<'t>(text: &'t str, code: &str, open: usize, close: usize, angles: bool) -> Vec<&'t str> {
    let bytes = code.as_bytes();
    let (mut all, mut depth, mut start) = (Vec::new(), 0, open + 1);
    for at in open + 1..close {
        match bytes[at] {
            b'(' | b'[' | b'{' => depth += 1,
            b')' | b']' | b'}' => depth -= 1,
            b'<' if angles => depth += 1,
            b'>' if angles && bytes[at - 1] != b'-' => depth -= 1,
            b',' if depth == 0 => {
                all.push(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    let last = text.get(start..close).unwrap_or_default();
    if !trim(last).is_empty() {
        all.push(last);
    }
    all
}

/// The name of a type without what passes a call on to the value that it holds: `Session` of `&'a mut league::Session`, `Api`
/// of `Arc<Api>`.
///
// port: src/extractors/plugins/rust/request-wrappers.ts#rustTypeName@9ba32a0c36b3
// port: src/extractors/plugins/rust/request-wrappers.ts#WRAPPERS@d2e3b38177e0
pub fn type_name(written: &str) -> Option<&str> {
    let of = trim(written);
    let of = js_regex!(r"^&\s*(?:'\w+\s+)?(?:mut\s+)?").exec(of, 0).map_or(of, |found| &of[found.end()..]);
    let mut of = trim(js_regex!(r"^(?:mut|dyn|impl)\s+").exec(of, 0).map_or(of, |found| &of[found.end()..]));
    for _ in 0..3 {
        let Some(found) = js_regex!(r"^((?:\w+::)*)(\w+)\s*<(.*)>$", "s").exec(of, 0) else { break };
        if !matches!(found.get(2), Some("Arc" | "Box" | "Rc" | "Cow")) {
            break;
        }
        let held = trim(found.get(3).unwrap_or_default());
        of = js_regex!(r"^(?:dyn|impl)\s+").exec(held, 0).map_or(held, |found| &held[found.end()..]);
    }
    js_regex!(r"^(?:\w+::)*([A-Z]\w*)\s*(?:<.*)?$", "s").first_group(of)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    #[test]
    fn a_function_knows_its_parameters_and_its_type() {
        let text = "impl<'a> Fetch for league::Session<'a> {\n    async fn get<T>(&self, path: &str, kit: HashMap<u8, Vec<u8>>, path: String) -> T {\n        fn inner(club: &Club) { club.go(\"}\", [1, 2]) }\n        path\n    }\n    fn told(&self);\n}\n";
        with_forms(text, |forms| {
            let code = RustCode::of(forms);
            assert_eq!(code.functions.iter().map(|function| function.name).collect::<Vec<_>>(), ["get", "inner"]);
            let at = text.find("club.go").unwrap();
            let inner = code.function_at(at).unwrap();
            assert_eq!((inner.name, inner.at, inner.param("club"), inner.param("path")), ("inner", text.find("fn inner").unwrap(), Some("&Club"), None));
            assert_eq!(code.line_at(at), 3);
            let get = code.function_at(text.find("path\n").unwrap()).unwrap();
            assert_eq!((get.name, get.param("path"), get.param("kit")), ("get", Some("String"), Some("HashMap<u8, Vec<u8>>")));
            assert_eq!((code.type_at(at), code.type_at(0), code.function_at(get.from).map(|function| function.name)), (Some("Session"), None, None));
            let open = at + "club.go".len();
            assert_eq!(code.arguments(open, closing_in_code(forms.code_text, open).unwrap()), ["\"}\"", "[1, 2]"]);
        });
    }

    #[test]
    fn a_type_has_a_name_without_what_holds_it() {
        let told = ["&'a mut league::Session", "Arc<Box<dyn ClubApi>>", "Vec<Club>", "&str", "impl Fetch"].map(type_name);
        assert_eq!(told, [Some("Session"), Some("ClubApi"), Some("Vec"), None, Some("Fetch")]);
    }
}
