//! How a type as written folds to the key that the kind of an argument is compared with.

use link_shared::written::{is_word, trim_end};
use model::is_space;
use std::borrow::Cow;

/// The words around a type that say nothing of which one it is.
const QUALIFIERS: [&str; 11] = ["const", "volatile", "constexpr", "static", "register", "mutable", "struct", "class", "enum", "union", "typename"];

/// The types of the language and of the standard library that have a key of their own.
fn key_of(name: &str) -> Option<&'static str> {
    Some(match name {
        "int32_t" | "wchar_t" | "char16_t" | "char32_t" => "int",
        "uint32_t" => "uint",
        "int16_t" => "short",
        "uint16_t" => "ushort",
        "int64_t" | "ssize_t" | "ptrdiff_t" | "intptr_t" => "long",
        "uint64_t" | "size_t" | "uintptr_t" => "ulong",
        "int8_t" => "char",
        "uint8_t" => "uchar",
        "bool" | "boolean" => "boolean",
        "string" | "QString" => "basic_string",
        "wstring" => "wstring",
        "string_view" => "string_view",
        "u8string" => "u8string",
        "cstring" => "string",
        "void" | "object" => "object",
        _ => return None,
    })
}

/// The key of a type that is written with the words of numbers alone, in any order (`long unsigned int`).
// port: src/extractors/plugins/cpp/arg-kinds.ts#arithmeticKey@5491d06f5945
fn arithmetic_key(name: &str) -> Option<&'static str> {
    let says = |word: &str| name.split(' ').any(|own| own == word);
    let is_number = |word: &str| matches!(word, "int" | "signed" | "unsigned" | "short" | "long" | "char" | "float" | "double");
    if !name.split(' ').all(is_number) {
        return None;
    }
    if says("double") {
        return Some(if says("long") { "ldouble" } else { "double" });
    }
    if says("float") {
        return Some("float");
    }
    let (signed, unsigned) = if says("char") {
        ("char", "uchar")
    } else if says("short") {
        ("short", "ushort")
    } else if says("long") {
        ("long", "ulong")
    } else {
        ("int", "uint")
    };
    Some(if says("unsigned") { unsigned } else { signed })
}

/// `const std::string&` is `basic_string`, `unsigned long long` is `ulong`, `const Club *` is `Club*` and `const char *` is
/// `string`, as a string literal is. The arguments of a template stay, so `Box<int>` and `Box<float>` are two types.
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppOverloadTypeKey@c92bb304aec3
pub(crate) fn overload_type_key(written: &str) -> Cow<'_, str> {
    if written == "?" || written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    if let Some(element) = written.strip_suffix("[]") {
        let element = overload_type_key(element);
        return if element == "char" { Cow::Borrowed("string") } else { Cow::Owned(format!("{element}[]")) };
    }
    let mut bare = without_qualifiers(written);
    let span = bare.find('<').zip(bare.rfind('>')).filter(|(open, close)| open < close);
    let arguments: Option<String> = span.map(|(open, close)| bare.drain(open..=close).filter(|c| !is_space(*c)).collect());
    // The star of a pointer to a function (`(*)`) is none of a pointer to a plain type.
    let stars = if bare.contains('(') { 0 } else { bare.matches('*').count() };
    let words: Vec<&str> = bare.split(|c| matches!(c, '&' | '*') || is_space(c)).filter(|word| !word.is_empty()).collect();
    let name = words.join(" ");
    // `std::` goes first: of `std:::Club` it leaves `:Club`.
    let name = name.strip_prefix("::").unwrap_or(&name).strip_prefix("std::").unwrap_or(&name);
    let name = name.rsplit_once("::").map_or(name, |(_, last)| last);
    if let Some(arguments) = arguments {
        return Cow::Owned(format!("{name}{arguments}"));
    }
    let key = arithmetic_key(name).or_else(|| key_of(name));
    match key {
        // A pointer to a `char` is a string of C, and one to `void` takes every pointer.
        Some("char") if stars == 1 => Cow::Borrowed("string"),
        Some("object") if stars == 1 => Cow::Borrowed("object"),
        Some(key) if stars == 0 => Cow::Borrowed(key),
        _ => Cow::Owned(format!("{}{}", key.unwrap_or(name), "*".repeat(stars))),
    }
}

/// The type with a space for each of the qualifiers.
fn without_qualifiers(written: &str) -> String {
    let mut bare = String::with_capacity(written.len());
    for part in written.split_inclusive(|c| !is_word(c)) {
        let word = part.trim_end_matches(|c| !is_word(c));
        bare.push_str(if QUALIFIERS.contains(&word) { " " } else { word });
        bare.push_str(&part[word.len()..]);
    }
    bare
}

/// Whether a parameter written so is a pointer, which nothing but a pointer fits.
// port: src/extractors/plugins/cpp/meta.ts#cppMeta.misfitCheckedParam@a76aa40a4c0e
pub(crate) fn misfit_checked_param(written: &str) -> bool {
    trim_end(written).ends_with('*')
}

/// Whether the key stands for a type that the compiler finds out.
// port: src/extractors/plugins/cpp/meta.ts#cppMeta.placeholderType@9d4b0d004871
pub(crate) fn placeholder_type(key: &str) -> bool {
    key == "auto" || key.starts_with("decltype")
}
