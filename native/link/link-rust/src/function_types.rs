use js_regex::js_regex;
use link_shared::written::{matching_bracket, split_type_args, trim_end};
use model::trim;

/// The types of the parameters in `FnOnce(&Club, u32) -> bool`, `impl for<'a> Fn(&'a Club)` and `Box<dyn FnMut(Club) + Send>`.
// port: src/extractors/plugins/rust/collection-element.ts#rustFunctionTypeParameters@1079e2955ffc
pub(crate) fn parameters(written: &str) -> Option<Vec<&str>> {
    let mut text = trim(written);
    while let Some(inner) = boxed(text) {
        text = trim(inner);
    }
    let head = js_regex!(r"^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(?:(?:impl|dyn)\s+)?(?:for\s*<[^<>]*>\s*)?(?:(?:[a-z_]\w*::)*Fn(?:Once|Mut)?|fn)\s*\(");
    let open = head.exec(text, 0)?.end() - 1;
    Some(split_type_args(&text[open + 1..matching_bracket(text, open, "")?]))
}

/// What a box, a counted pointer or an option holds.
fn boxed(text: &str) -> Option<&str> {
    let (path, rest) = text.split_once('<')?;
    let inner = rest.strip_suffix('>')?;
    let mut parts = trim_end(path).rsplit("::");
    let is_module = |part: &str| js_regex!(r"^[a-z_]\w*$").test(part);
    (matches!(parts.next()?, "Box" | "Rc" | "Arc" | "Option") && parts.all(is_module)).then_some(inner)
}
