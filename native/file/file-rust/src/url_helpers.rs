//! The functions that do no more than make an address (`fn club_url(id: u32) -> String { format!("/clubs/{}", id) }`).

use file_program::{Forms, Function};
use js_regex::js_regex;
use model::{trim, trim_start};

use crate::syntax::{arguments, closing};

/// Tells of each function the address that it makes, with its parameters as `{name}`.
///
// port: src/extractors/plugins/rust/url-helpers.ts#addRustUrlTemplates@ec0b0beceba0
pub fn add(forms: &Forms, functions: &mut [Function]) {
    for function in functions.iter_mut().filter(|function| !function.name.contains('.') && function.end_line >= function.line) {
        function.url_template = template(forms.rows(forms.text, function.line as usize - 1, function.end_line as usize), function);
    }
}

fn template(text: &str, function: &Function) -> Option<String> {
    if !text.contains("format!") {
        return None;
    }
    let params_end = closing(text, text.find('(')?)?;
    let from = params_end + text[params_end..].find('{')?;
    let to = closing(text, from)?;
    if !trim(&text[to + 1..]).is_empty() {
        return None;
    }
    let body = &text[from + 1..to];
    let found = js_regex!(r#"^\s*(?:return\s+)?format!\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,?([\s\S]*)\)\s*;?\s*$"#).exec(body, 0)?;
    let params: Vec<&str> =
        function.params.iter().map(|param| js_regex!(r"^mut\s+").exec(&*param.name, 0).map_or(&*param.name, |found| &param.name[found.end()..])).collect();
    let arguments: Vec<&str> = arguments(found.get(2)?).into_iter().map(|argument| without_reference(trim(argument))).collect();
    let is_param = |name: &str| !name.is_empty() && name != "self" && params.contains(&name);
    placed(found.get(1)?, &arguments, is_param)
}

/// An argument without the `&` before it.
pub fn without_reference(argument: &str) -> &str {
    let Some(of) = argument.strip_prefix('&').map(trim_start) else { return argument };
    js_regex!(r"^mut\s+").exec(of, 0).map_or(of, |found| &of[found.end()..])
}

/// The template with what stands in its places. None: it is no address.
///
// port: src/extractors/plugins/rust/url-helpers.ts#templateOf@98fdebd4fe75
fn placed(template: &str, arguments: &[&str], is_param: impl Fn(&str) -> bool) -> Option<String> {
    let value = |of: Option<&str>| {
        let Some(of) = of else { return "{}".to_string() };
        if let Some(text) = js_regex!(r#"^"((?:[^"\\]|\\.)*)"$"#).first_group(of) {
            text.to_string()
        } else if is_param(of) {
            ["{", of, "}"].concat()
        } else if js_regex!(r"^[A-Za-z_][\w.]*$").test(of) {
            ["${", of, "}"].concat()
        } else {
            "{}".to_string()
        }
    };
    let mut left = arguments.iter().copied();
    let out = js_regex!(r"\{\{|\}\}|\{([A-Za-z_]\w*|\d+)?(?::[^}]*)?\}", "g").replace_with(template, |found| match (found.as_str(), found.get(1)) {
        ("{{", _) => "{".to_string(),
        ("}}", _) => "}".to_string(),
        (_, None) => value(left.next()),
        (_, Some(index)) if index.starts_with(|c: char| c.is_ascii_digit()) => value(index.parse().ok().and_then(|index: usize| arguments.get(index).copied())),
        (_, Some(name)) => value(Some(name)),
    });
    out.contains('/').then_some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;
    use file_program::Param;

    fn told(text: &str) -> Option<String> {
        with_forms(text, |forms| {
            let params = ["mut club", "id"].map(|name| Param { name: name.into(), of: None, ..Param::default() });
            let mut functions = [Function { params: params.into(), ..Function::new("club_url", 1, forms.count() as u32) }];
            add(forms, &mut functions);
            functions[0].url_template.take()
        })
    }

    #[test]
    fn a_function_that_makes_an_address_tells_it() {
        let text = "fn club_url(mut club: &str, id: u32) -> String {\n    return format!(\"{BASE}/{0}/{}/{:>5}/{}/{{x}}\", &club, \"kit\", id + 1);\n}";
        assert_eq!(told(text).as_deref(), Some("${BASE}/{club}/{club}/kit/{}/{x}"));
        assert_eq!(told("fn club_url(id: u32) -> String { format!(\"/clubs/{id}/{}\") }").as_deref(), Some("/clubs/{id}/{}"));
    }

    #[test]
    fn a_function_that_does_more_tells_nothing() {
        assert_eq!(told("fn club_url(id: u32) -> String { log(id); format!(\"/clubs/{id}\") }"), None);
        assert_eq!(told("fn title(id: u32) -> String { format!(\"club {id}\") }"), None);
        assert_eq!(told("fn club_url(id: u32) -> String;"), None);
    }
}
