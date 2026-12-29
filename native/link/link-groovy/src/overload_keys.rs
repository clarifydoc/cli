//! How a declared type folds to the key that the kind of an argument is compared with.

use js_regex::js_regex;
use link_shared::written::{after_last, without_spaces};
use std::borrow::Cow;

/// `Integer` is `int`, `java.lang.String` is `string` as a literal is, `List<Club>` is `List`. A `Closure` is the open key of a
/// function, which a closure of any shape fits.
// port: src/extractors/plugins/groovy/overload-keys.ts#groovyOverloadTypeKey@ff662387bd9c
pub(crate) fn overload_type_key(written: &str) -> Cow<'_, str> {
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let plain = js_regex!(r"@[\w.]+(?:\([^)]*\))?\s*", "g").replace(written, "");
    let plain = without_spaces(&plain);
    let array = &plain[plain.trim_end_matches("[]").len()..];
    let name = plain.split_once('<').map_or(&*plain, |(name, _)| name).trim_end_matches("[]");
    let name = after_last(name.strip_suffix("...").unwrap_or(name), ".");
    let key = match name {
        "Closure" if array.is_empty() => "->",
        "int" | "Integer" => "int",
        "long" | "Long" => "long",
        "short" | "Short" => "short",
        "byte" | "Byte" => "byte",
        "float" | "Float" => "float",
        "double" | "Double" => "double",
        "char" | "Character" => "char",
        "boolean" | "Boolean" => "boolean",
        "String" | "GString" | "CharSequence" => "string",
        "Object" | "def" => "object",
        _ => name,
    };
    Cow::Owned(format!("{key}{array}"))
}
