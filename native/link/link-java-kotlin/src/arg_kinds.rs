//! How a type as written folds to the key that the kind of an argument is compared with, and what the two languages say of an
//! argument themselves.

use js_regex::js_regex;
use link_api::ValueForm;
use link_shared::{split_top_level, Split};
use model::{is_space, trim};
use std::borrow::Cow;

/// The key of a value of the language, by the name of its type or of the box around it.
fn value_key(name: &str) -> Option<&'static str> {
    Some(match name {
        "int" | "Integer" | "Int" => "int",
        "long" | "Long" => "long",
        "short" | "Short" => "short",
        "byte" | "Byte" => "byte",
        "float" | "Float" => "float",
        "double" | "Double" => "double",
        "char" | "Character" | "Char" => "char",
        "boolean" | "Boolean" => "boolean",
        "String" => "string",
        "Object" | "Any" => "object",
        _ => return None,
    })
}

fn is_number(key: &str) -> bool {
    matches!(key, "int" | "long" | "short" | "byte" | "float" | "double")
}

/// The keys that are of one type of value each. That of `Object` is not.
fn is_value(key: &str) -> bool {
    is_number(key) || matches!(key, "char" | "boolean" | "string")
}

/// The name without one of the kinds of number that the JDK has a functional interface for in front.
fn after_number(name: &str) -> Option<&str> {
    ["Int", "Long", "Double"].iter().find_map(|number| name.strip_prefix(number))
}

/// What the functional interfaces of the JDK take and whether they return something: `Runnable` and the consumers do not.
/// That tells `run(Runnable)` from `run(Supplier<T>)` for a closure.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#jdkFunctionalKey@0c0017df7fe0
fn jdk_functional_key(name: &str) -> Option<&'static str> {
    // What a kind of number in front leaves (`IntSupplier`), and the same behind `To` and behind `Obj`.
    let plain = after_number(name).unwrap_or(name);
    let to_number = name.strip_prefix("To").and_then(after_number);
    let between_numbers = after_number(name).and_then(|rest| rest.strip_prefix("To")).and_then(after_number);
    let beside_number = name.strip_prefix("Obj").and_then(after_number);
    Some(match plain {
        "Runnable" if plain == name => "->0:void",
        "Callable" if plain == name => "->0:value",
        "Supplier" => "->0:value",
        _ if name == "BooleanSupplier" => "->0:value",
        "Consumer" => "->1:void",
        _ if name == "BiConsumer" || beside_number == Some("Consumer") => "->2:void",
        "Predicate" | "UnaryOperator" => "->1:value",
        "BinaryOperator" => "->2:value",
        _ if matches!(name, "Bi" | "BiPredicate") => "->2:value",
        "Function" => "->1:value",
        _ if to_number == Some("Function") || between_numbers == Some("Function") => "->1:value",
        _ if name == "BiFunction" || to_number == Some("BiFunction") => "->2:value",
        _ => return None,
    })
}

/// The name of a type without its annotations, its package, its arguments and the mark that it may be null. An array keeps its
/// brackets.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#simpleType@54c6cb8c176c
fn simple_type(written: &str) -> String {
    let plain = if written.contains('@') { Cow::Owned(js_regex!(r"@[\w.]+(?:\([^)]*\))?\s*", "g").replace(written, "")) } else { Cow::Borrowed(written) };
    let mut plain: String = plain.chars().filter(|c| !is_space(*c)).collect();
    if plain.ends_with('?') {
        plain.pop();
    }
    let without_brackets = |text: &str| {
        let bare = text.trim_end_matches("[]");
        bare.len()
    };
    let array = &plain[without_brackets(&plain)..];
    let base = plain.split_once('<').map_or(plain.as_str(), |(base, _)| base);
    let base = &base[..without_brackets(base)];
    let base = base.strip_suffix("...").unwrap_or(base);
    let name = base.rsplit_once('.').map_or(base, |(_, name)| name);
    format!("{name}{array}")
}

/// `Integer` is `int`, `java.lang.String` is `string`, `Supplier<T>` is `->0:value` and `Club<X>` is `Club`.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#javaOverloadTypeKey@11d1de1fe926
pub(crate) fn java_type_key(written: &str) -> Cow<'_, str> {
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let name = simple_type(written);
    value_key(&name).or_else(|| jdk_functional_key(&name)).map_or(Cow::Owned(name), Cow::Borrowed)
}

/// Whether the type is one of the values of Java or the box around one.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#javaValueForm@73c4cffb4993
pub(crate) fn java_value_form(written: &str) -> Option<ValueForm> {
    match simple_type(written).as_str() {
        "int" | "long" | "short" | "byte" | "float" | "double" | "char" | "boolean" => Some(ValueForm::Primitive),
        "Integer" | "Long" | "Short" | "Byte" | "Float" | "Double" | "Character" | "Boolean" => Some(ValueForm::Boxed),
        _ => None,
    }
}

/// The types of the library that a value may be passed as, beside `Object`. `[]` asks for any array.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#javaValueSupertypes@bded5f875db2
pub(crate) fn value_supertypes(key: &str) -> Option<&'static [&'static str]> {
    match key {
        "[]" => Some(&["Cloneable", "Serializable"]),
        "string" => Some(&["CharSequence", "Comparable", "Serializable", "Constable", "ConstantDesc"]),
        "char" | "boolean" => Some(&["Comparable", "Serializable", "Constable"]),
        _ if is_number(key) => Some(&["Number", "Comparable", "Serializable", "Constable", "ConstantDesc"]),
        _ => None,
    }
}

/// The keys of Java, and those of Kotlin's function types: `() -> Unit` is `->0:void`.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#kotlinOverloadTypeKey@320de95ba2a4
pub(crate) fn kotlin_type_key(written: &str) -> Cow<'_, str> {
    if written.starts_with("->") {
        return Cow::Borrowed(written);
    }
    let function = js_regex!(r"^\(?\s*(?:suspend\s+)?(?:[\w.<>?]+\.)?\(([^()]*)\)\s*->\s*(.+?)\)?\??$", "s");
    if let Some(found) = function.exec(trim(written), 0) {
        let params = trim(found.get(1).unwrap_or_default());
        let count = if params.is_empty() { 0 } else { split_top_level(params, Split { brackets: "()[]<>", quotes: "", ..Split::default() }).len() };
        let result = if trim(found.get(2).unwrap_or_default()) == "Unit" { "void" } else { "value" };
        return Cow::Owned(format!("->{count}:{result}"));
    }
    if simple_type(written) == "Unit" {
        return Cow::Borrowed("?");
    }
    java_type_key(written)
}

/// What Kotlin says of an argument itself: `null` goes only where the type is written so, and no number is widened. Only a
/// literal takes the kind of number that the parameter asks for, and its kind does not tell it from a variable.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#kotlinRefusesArgument@d5eb389583b0
pub(crate) fn kotlin_refuses(kind: &str, written: &str) -> Option<bool> {
    if kind == "null" {
        return Some(!written.trim_end_matches(is_space).ends_with('?'));
    }
    let wanted = kotlin_type_key(written);
    (is_value(kind) && is_value(&wanted)).then(|| if kind == "int" { !matches!(&*wanted, "int" | "long" | "short" | "byte") } else { *kind != *wanted })
}

/// What Java says of an argument itself: a primitive refuses `null`, though the box around one has the same key and takes it,
/// and an `Object` refuses a lambda, which needs a functional interface.
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#javaRefusesArgument@1a96e0023790
pub(crate) fn java_refuses(kind: &str, written: &str) -> Option<bool> {
    if kind.starts_with("->") {
        return (simple_type(written) == "Object").then_some(true);
    }
    (kind == "null").then(|| java_value_form(written) == Some(ValueForm::Primitive))
}

/// The type that an argument written as a chain of calls names: a getter by what it is called (`cs.getTime(12)` is a `Time`),
/// or a class by a factory of its own (`Time.valueOf("")`).
// port: src/extractors/plugins/java-kotlin/arg-kinds.ts#javaResultTypeHint@1896eadedf59
pub(crate) fn result_type_hint(kind: &str) -> Option<&str> {
    let of_getter = js_regex!(r"^\.(?:[\w$]+\.)+get([A-Z]\w*)\([^()]*\)$");
    let of_factory = js_regex!(r"^\.([A-Z]\w*)\.(?:valueOf|of|from|parse[A-Z]?\w*)\([^()]*\)$");
    of_getter.first_group(kind).or_else(|| of_factory.first_group(kind))
}
