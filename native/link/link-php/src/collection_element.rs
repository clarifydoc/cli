use crate::names::without_root;
use link_api::ElementUse;
use link_shared::collection_element_text;
use link_shared::written::{is_word, split_type_args, type_arguments};
use model::trim;
use std::borrow::Cow;

/// The types of the language that are no class.
const SCALARS: [&str; 14] = ["int", "string", "float", "bool", "array", "mixed", "object", "callable", "iterable", "null", "void", "self", "static", "true"];

/// `/^\\?[A-Za-z_][\w\\]*$/`: the name of a class, with its namespaces or without.
fn is_class_path(text: &str) -> bool {
    let name = without_root(text);
    name.starts_with(|first: char| first != '\\' && !first.is_ascii_digit()) && name.chars().all(|c| is_word(c) || c == '\\')
}

// port: src/extractors/plugins/php/collection-element.ts#phpClass@5ffd640d288c
fn class_of(written: &str) -> Option<&str> {
    let t = trim(written);
    let t = t.strip_prefix('?').unwrap_or(t);
    let scalar = || t.eq_ignore_ascii_case("false") || SCALARS.iter().any(|scalar| t.eq_ignore_ascii_case(scalar));
    (is_class_path(t) && !scalar()).then_some(t)
}

/// The element that a loop over a type of PHPDoc hands out: `Club[]`, `list<Club>`, `array<int, Club>`,
/// `iterable<Club>` and `Collection<int, Club>`. Nothing where the keys are written and are no numbers: such an array may
/// be a map or a shape.
// port: src/extractors/plugins/php/collection-element.ts#phpCollectionElement@d6417724ad8b
pub(crate) fn collection_element<'t>(written: &'t str, _: Option<ElementUse>) -> Option<Cow<'t, str>> {
    let text = trim(written);
    let text = text.strip_prefix('?').unwrap_or(text);
    let text = text.strip_prefix("non-empty-").unwrap_or(text);
    let Some((path, inner)) = type_arguments(text).filter(|(path, _)| is_class_path(path)) else {
        return match collection_element_text(text)? {
            Cow::Borrowed(element) => class_of(element).map(Cow::Borrowed),
            Cow::Owned(element) => class_of(&element).map(|class| Cow::Owned(class.to_string())),
        };
    };
    let name = path.rsplit('\\').next()?;
    if !matches!(name, "list" | "iterable" | "Collection" | "Enumerable" | "Traversable" | "Generator" | "ArrayObject" | "array") {
        return None;
    }
    match split_type_args(inner)[..] {
        [element] | ["int" | "positive-int" | "non-negative-int", element] => class_of(element).map(Cow::Borrowed),
        _ => None,
    }
}
