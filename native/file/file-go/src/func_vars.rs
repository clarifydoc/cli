//! Variables of the package that hold a function: it is read as one of the variable's name.

use std::borrow::Cow;

use file_core::inline_body;
use file_program::Forms;
use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;

use crate::signature::literal_params;
use crate::syntax::{body_at, depth_of, result_text};

/// A `func` that begins a function without a name: no type, no field and no member.
// port: src/extractors/plugins/go/func-vars.ts#FUNC_LITERAL@a443fac035f6
fn literal() -> &'static JsRegex {
    js_regex!(r"(?<![\w.\]*])func\s*\(", "g")
}

/// The variables that hold a function, by the lines they stand on.
///
// port: src/extractors/plugins/go/func-vars.ts#goFuncVars@136fdda3f487
pub fn func_vars<'t>(forms: &Forms<'t>) -> LookupMap<usize, &'t str> {
    let mut found = LookupMap::new();
    let (mut depth, mut in_block) = (0i32, false);
    for (row, line) in forms.code.iter().enumerate() {
        let line = line.text;
        if depth == 0 && js_regex!(r"^var\s*\(").test(line) {
            in_block = true;
        } else if (depth == 0 && js_regex!(r"^var\s").test(line)) || (in_block && depth == 1 && js_regex!(r"^\s+[A-Za-z_]").test(line)) {
            if let Some(name) = func_var_at(forms.code_text, forms.start_of(row), line) {
                found.insert(row, name);
            }
        }
        depth += line.bytes().map(depth_of).sum::<i32>();
        if depth <= 0 {
            depth = 0;
            in_block = false;
        }
    }
    found
}

// port: src/extractors/plugins/go/func-vars.ts#funcVarAt@573f6df081ac
// port: src/extractors/plugins/go/func-vars.ts#SPEC_HEAD@25d698915ada
fn func_var_at<'t>(text: &str, start: usize, line: &'t str) -> Option<&'t str> {
    let head = js_regex!(r"^(\s*(?:var\s+)?)([A-Za-z_]\w*)\b([^=]*?)=(?!=)").exec(line, 0)?;
    let name = head.get(2).filter(|name| !matches!(*name, "_" | "var"))?;
    if js_regex!(r"^\s*,").test(head.get(3)?) {
        return None;
    }
    let mut from = start + head.end();
    let end = initializer_end(text, from);
    while let Some(found) = literal().exec(text, from).filter(|found| found.start() < end) {
        from = found.end();
        let Some(body) = body_at(text, found.end() - 1).filter(|body| body.end <= end) else { continue };
        // A function that is called where it stands is run once, and the variable holds what it gave.
        let behind = &text[body.end + 1..];
        let behind = &behind[..behind.floor_char_boundary(39 * 3)];
        if js_regex!(r"^\s*\(").exec(behind, 0).is_some_and(|call| js_regex::units(call.as_str()) <= 39) {
            from = body.end + 1;
            continue;
        }
        return Some(name);
    }
    None
}

// port: src/extractors/plugins/go/func-vars.ts#initializerEnd@39b9b0fa41af
fn initializer_end(text: &str, from: usize) -> usize {
    let mut depth = 0i32;
    for (at, byte) in text.bytes().enumerate().skip(from) {
        depth += depth_of(byte);
        if depth < 0 || depth == 0 && matches!(byte, b'\n' | b';') {
            return at;
        }
    }
    text.len()
}

/// Where the body begins on the line of a declaration: behind the `{` of the function that a variable holds.
///
// port: src/extractors/plugins/go/func-vars.ts#goInlineBodyColumn@5ff4032129ec
pub fn body_column(line: &str, from: usize) -> Option<usize> {
    if !js_regex!(r"^\s*(?:var\s+)?[A-Za-z_]\w*$").test(&line[..from]) {
        return inline_body(line, from);
    }
    let (_, open) = literal_at(line, from)?;
    result_text(line, open)?.1.map(|body| body + 1)
}

/// The first function that stands behind the `=`: where its `func` and its parameters begin.
///
// port: src/extractors/plugins/go/func-vars.ts#literalAt@667c71fe1c5a
fn literal_at(line: &str, from: usize) -> Option<(usize, usize)> {
    let assigned = js_regex!(r"=(?!=)").exec(&line[from..], 0)?;
    let found = literal().exec(line, from + assigned.end())?;
    Some((found.start(), found.end() - 1))
}

/// The parameters of the function that a variable holds, where it begins on the variable's line.
///
// port: src/extractors/plugins/go/func-vars.ts#goFuncVarParams@b2b42e599e86
pub fn func_var_params<'t>(forms: &Forms<'t>, row: usize, name: &str) -> Vec<Cow<'t, str>> {
    let line = forms.raw.get(row).map_or("", |line| line.text);
    let found = line.find(name).and_then(|at| literal_at(line, at + name.len()));
    found.map_or_else(Vec::new, |(func, _)| literal_params(forms, row, func))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn vars(text: &str) -> Vec<(usize, String)> {
        with_forms(text, |forms| {
            let found = func_vars(forms);
            (0..forms.count()).filter_map(|row| found.get(&row).map(|name| (row, name.to_string()))).collect()
        })
    }

    #[test]
    fn a_variable_of_the_package_can_hold_a_function() {
        let text = "var kick = func(a int) {\n}\nvar (\n\tpass func(int) = wrap(func(a int) interface{} { b() })\n\tgoal = 1\n)\nvar club = func() Club { a }()\nvar a, b = func() {}, 1\nvar _ = func() {}\nfunc f() {\n\tx = func() {}\n}";
        assert_eq!(vars(text), [(0, "kick".to_string()), (3, "pass".to_string())]);
        assert_eq!(vars("var a = func() {}(1); func() {}"), []);
        assert_eq!(vars("var a = b(func() {}(1), func() {})"), [(0, "a".to_string())]);
    }

    #[test]
    fn its_body_and_parameters_are_those_of_the_function() {
        let line = "var kick = wrap(func(w Writer, r *Request) interface{} { a() })";
        assert_eq!(body_column(line, 8), Some(line.find(" a()").unwrap()));
        assert_eq!((body_column("var kick = wrap(", 8), body_column("func Kick() { a", 9)), (None, Some(13)));
        with_forms(line, |forms| assert_eq!(func_var_params(forms, 0, "kick"), ["w Writer", "r *Request"]));
        with_forms("var kick func(int) = other", |forms| assert_eq!(func_var_params(forms, 0, "kick").len(), 0));
    }
}
