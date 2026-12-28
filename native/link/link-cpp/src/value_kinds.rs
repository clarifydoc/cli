//! What a type or a template argument as written says of the values behind it: whether they are taken by reference, only read,
//! or no type at all.

use js_regex::js_regex;
use link_api::{AliasHolds, AliasedValue, ParameterBinding};
use link_shared::written::{is_word, trim_end};
use model::{is_space, trim, FunctionInfoTemplateParameterKinds as TemplateKind, ValueBinding};
use std::borrow::Cow;

/// The type without the arguments of its outermost template (`Queue<Player>*`: `Queue*`).
// port: src/extractors/plugins/cpp/arg-kinds.ts#withoutTypeArguments@8c23a6c86222
fn without_type_arguments(written: &str) -> Cow<'_, str> {
    match written.find('<').zip(written.rfind('>')).filter(|(open, close)| open < close) {
        Some((open, close)) => Cow::Owned(format!("{}{}", &written[..open], &written[close + 1..])),
        None => Cow::Borrowed(written),
    }
}

fn says_const(written: &str) -> bool {
    js_regex!(r"\bconst\b").test(written)
}

/// The template parameter that a parameter written `T&&` forwards. A class of that name is told by who asks.
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppForwardedParameter@541755122240
pub(crate) fn forwarded_parameter(written: &str) -> Option<&str> {
    js_regex!(r"^([A-Za-z_]\w*)\s*&&$").first_group(trim(written))
}

/// Whether what a pointer reaches is only read: `const Car*` yes, `Car* const` no. Nothing for all that is not one pointer
/// (`Car`, `const Car&`, `Car**`).
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppPointeeConst@feb4a87ec980
pub(crate) fn pointee_const(written: &str) -> Option<bool> {
    let bare = without_type_arguments(written);
    let (pointee, behind) = bare.split_once('*').filter(|(_, behind)| !behind.contains('*'))?;
    let is_qualifier = |word: &str| matches!(word, "" | "const" | "volatile" | "restrict" | "__restrict" | "__restrict__");
    (!bare.contains(['&', '[']) && behind.split(is_space).all(is_qualifier)).then(|| says_const(pointee))
}

/// What a `&` or a `&&` takes, with a `const` or without.
// port: src/extractors/plugins/cpp/arg-kinds.ts#referenceBinding@44d262894d7c
fn reference_binding(readonly: bool, reference: &str) -> ValueBinding {
    match (reference, readonly) {
        ("&&", true) => ValueBinding::TemporaryReadonly,
        ("&&", false) => ValueBinding::Temporary,
        (_, true) => ValueBinding::Readonly,
        (_, false) => ValueBinding::Named,
    }
}

/// What a parameter written `const Kit&`, `Kit&` or `Kit&&` takes by reference, and the type under the reference without its
/// `const` and without blanks. The `const` of a pointer stands after its last star. Nothing for a parameter taken by value.
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppParameterBinding@9b285cde70c8
pub(crate) fn parameter_binding(written: &str) -> Option<ParameterBinding<'_>> {
    let found = js_regex!(r"(&&?)\s*$").exec(written, 0)?;
    if without_type_arguments(written).contains('(') {
        return None;
    }
    let under = &written[..found.start()];
    let bare = without_type_arguments(under);
    let readonly = says_const(bare.rsplit_once('*').map_or(&*bare, |(_, behind)| behind));
    let referent = if bare.contains('*') {
        Cow::Borrowed(under)
    } else {
        let without_front = js_regex!(r"^\s*(?:const\s+)?").replace(under, "");
        Cow::Owned(js_regex!(r"(?:\s|\b)const\s*$").replace(&*without_front, ""))
    };
    let referent: String = referent.chars().filter(|c| !is_space(*c)).collect();
    Some(ParameterBinding { binding: reference_binding(readonly, found.get(1).unwrap_or_default()), referent: Cow::Owned(referent) })
}

/// Whether what a pointer of the library that owns its value reaches is only read (`unique_ptr<const Kit>`). Nothing for any
/// other type.
// port: src/extractors/plugins/cpp/arg-kinds.ts#owningPointerReadonly@caaeffcb9306
fn owning_pointer_readonly(written: &str) -> Option<bool> {
    let without_const = js_regex!(r"\bconst\s*$").replace(written, "");
    let owning = js_regex!(
        r"^(?:[\w\s:]*[\s:])?(?:unique_ptr|shared_ptr|QSharedPointer|QScopedPointer|QPointer|scoped_refptr|intrusive_ptr|ComPtr|CComPtr|not_null|observer_ptr)\s*<([^;]*)>[\s&]*$"
    );
    let pointee = without_type_arguments(owning.first_group(&*without_const)?).into_owned();
    let pointee = trim(pointee.split_once(',').map_or(&*pointee, |(pointee, _)| pointee));
    Some(js_regex!(r"^const\b|\bconst$").test(pointee))
}

/// What a value of an alias holds that stands for the type: `const Kit&` a reference to one that is only read, `Kit*` and
/// `std::shared_ptr<Kit>` a pointer to one that may be changed. Nothing for a function, an array, a pointer to a pointer, and a
/// type that a trait or a type parameter makes (`std::add_const_t<Kit>`, `typename T::reference`).
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppAliasedValue@0080a803d540
pub(crate) fn aliased_value(written: &str) -> Option<AliasedValue> {
    if let Some(readonly) = owning_pointer_readonly(written) {
        return Some(AliasedValue { held: AliasHolds::Pointer, readonly });
    }
    let bare = without_type_arguments(written);
    let bare = trim(&bare);
    let is_made = js_regex!(r"[(\[]|\b(?:typename|auto|decltype)\b|::\s*(?:\w*(?:reference|pointer)|type)\b");
    if is_made.test(bare) || js_regex!(r"_t\s*<").test(written) {
        return None;
    }
    let (pointee, behind) = bare.split_once('*').map_or((bare, None), |(pointee, behind)| (pointee, Some(behind)));
    let held = match behind {
        Some(behind) if behind.contains('*') => return None,
        Some(_) => AliasHolds::Pointer,
        None if bare.ends_with('&') => AliasHolds::Reference,
        None => AliasHolds::Value,
    };
    Some(AliasedValue { held, readonly: says_const(pointee) })
}

/// Whether a template argument as a call writes it is a value (`&kick`, `-1`, `sizeof(T)`, `Trait<T>::value`) or a type (a
/// number's, one with arguments, a pointer or a reference). Nothing for a name, which may be either, and for an expression.
// port: src/extractors/plugins/cpp/arg-kinds.ts#cppTemplateArgumentKind@a4203bb7911f
pub(crate) fn template_argument_kind(written: &str) -> Option<TemplateKind> {
    let written = trim(written);
    if js_regex!(r#"^(?:&|-?\d|"|'|true$|false$|nullptr$|sizeof\b|alignof\b)"#).test(written) {
        // More may stand behind the brackets: `sizeof(T) * 2`.
        let asks_size = js_regex!(r"^(?:sizeof|alignof)\b").test(written);
        let is_whole = !asks_size || js_regex!(r"^(?:sizeof|alignof)\s*(?:\.\.\.\s*)?\([^()]*\)$").test(written);
        return is_whole.then_some(TemplateKind::Value);
    }
    let (mut depth, mut outside, mut has_arguments) = (0, String::new(), false);
    for c in written.chars() {
        match c {
            '<' => {
                depth += 1;
                has_arguments = true;
            }
            '>' if depth == 0 => return None,
            '>' => depth -= 1,
            _ if depth == 0 => outside.push(c),
            _ => {}
        }
    }
    if depth != 0 {
        return None;
    }
    if trim_end(&outside).ends_with("::value") {
        return Some(TemplateKind::Value);
    }
    let bare = without_marks(trim_end(&outside));
    let is_marked = bare.len() < trim_end(&outside).len();
    let is_path = bare.chars().all(|c| is_word(c) || c == ':' || is_space(c));
    if !is_path || trim(bare).is_empty() || bare.ends_with("_v") {
        return None;
    }
    let of_language = js_regex!(r"^(?:(?:const|volatile|unsigned|signed)\s+)*(?:int|long|short|char|float|double|bool|void|auto|wchar_t|size_t|u?int\d+_t)\b");
    (has_arguments || is_marked || of_language.test(bare)).then_some(TemplateKind::Type)
}

/// The type without the signs of a pointer and a reference and the qualifiers at its end.
fn without_marks(written: &str) -> &str {
    let mut bare = written;
    while let Some(found) = js_regex!(r"\s*(?:[*&]+|\bconst|\bvolatile)$").exec(bare, 0) {
        bare = &bare[..found.start()];
    }
    bare
}

/// Whether a parameter takes a list in braces: a `std::initializer_list<Club>`.
// port: src/extractors/plugins/cpp/meta.ts#cppMeta.bracedListType@6f9bdad11856
pub(crate) fn braced_list_type(written: &str) -> bool {
    js_regex!(r"^(?:const\s+)?(?:::)?(?:std::)?initializer_list\s*<").test(written)
}
