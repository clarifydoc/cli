//! The one named type that a written type comes to for who calls a member of a value: what is around it comes off, layer by
//! layer (`receiverTypeName` of `src/extractors/shared/type-parser.ts`).

use crate::type_text::{closing_bracket, match_generic, split_on};
use crate::{is_space, is_word, trim, trim_start};

/// The members of a union that only add absence: `Club | null` still is a `Club`, as is PHP's `Club|false`, whose `false`
/// says that it failed.
const ABSENT_TYPES: [&str; 7] = ["null", "undefined", "None", "NoneType", "nil", "void", "false"];

/// The words that stand before a type and leave it the same one for who calls a member. `any` and `some` are Swift's.
const MODIFIERS: [&str; 9] = ["dyn", "impl", "mut", "readonly", "final", "const", "lateinit", "any", "some"];

/// `/^[A-Za-z_]\w*$/`, and a `$` anywhere where `dollar` says so.
pub fn is_name(text: &str, dollar: bool) -> bool {
    !text.starts_with(|first: char| first.is_ascii_digit()) && !text.is_empty() && text.chars().all(|c| is_word(c) || dollar && c == '$')
}

pub fn is_absent(name: &str) -> bool {
    ABSENT_TYPES.contains(&name)
}

/// The names of a path, whichever of `\`, `::` and `.` separates it.
pub fn parts_of(path: &str) -> impl Iterator<Item = &str> {
    path.split(['\\', '.']).flat_map(|part| part.split("::"))
}

/// The last of them that is not empty.
pub fn last_part(path: &str) -> Option<&str> {
    parts_of(path).filter(|part| !part.is_empty()).last()
}

/// The type without its layers, twelve at most. None: the value is of no one named type.
pub fn peeled(raw: &str, is_wrapper: impl Fn(&str) -> bool) -> Option<&str> {
    let mut s = raw;
    for _ in 0..12 {
        s = trim(s);
        if s.is_empty() {
            return None;
        }
        match peel(s, &is_wrapper) {
            Peeled::To(inner) => s = inner,
            Peeled::NoReceiver => return None,
            Peeled::Bare => break,
        }
    }
    Some(s)
}

/// What one layer of a written type leaves.
enum Peeled<'t> {
    To(&'t str),
    /// The value is no one named type.
    NoReceiver,
    /// There is no layer.
    Bare,
}

/// Takes the outermost layer off a type that is trimmed and not empty. `is_wrapper` says whether a generic type passes the
/// calls on it on to its argument.
fn peel(s: &str, is_wrapper: impl Fn(&str) -> bool) -> Peeled<'_> {
    use Peeled::{Bare, NoReceiver, To};
    // A forward reference in quotes (`"ClubRepo"` in Python).
    if let Some(quote) = s.chars().next().filter(|first| matches!(first, '\'' | '"')) {
        let inner = s[1..].strip_suffix(quote);
        if let Some(inner) = inner.filter(|inner| !inner.is_empty() && !inner.contains(['\'', '"'])) {
            return To(inner);
        }
    }
    // Nullability, and what unwraps by itself.
    if let Some(inner) = s.strip_prefix('?').or_else(|| s.strip_suffix(['?', '!'])) {
        return To(inner);
    }
    // References, pointers, trait objects, words of the declaration.
    if let Some(inner) = s.strip_prefix('&').filter(|inner| !inner.is_empty()) {
        return To(without_word(without_lifetime(inner), &["mut"]).unwrap_or(without_lifetime(inner)));
    }
    if let Some(inner) = without_word(s, &MODIFIERS) {
        return To(inner);
    }
    // One pair of parentheses around the whole, as in `(any Club)?`: `(Int) -> Int` is left alone.
    if s.starts_with('(') && closing_bracket(s, 0, (b'(', b')')) == Some(s.len() - 1) {
        return To(&s[1..s.len() - 1]);
    }
    if let Some(inner) = s.strip_prefix('*').filter(|inner| inner.starts_with(|c: char| is_word(c) && !c.is_ascii_digit())) {
        return To(inner);
    }
    // A collection or a channel does not have the methods of its elements. Visual Basic writes a list `Name()`.
    if s.ends_with("[]") || s.ends_with("()") || s.starts_with('[') || s.starts_with("map[") || is_channel(s) {
        return NoReceiver;
    }
    if let Some(name) = basic_generic(s) {
        return To(name);
    }
    // The bounds of a Rust type (`dyn Club + Send`): the trait is the first that is no lifetime.
    let bounds = split_on(s, '+');
    if bounds.len() > 1 {
        return bounds.into_iter().find(|bound| !bound.starts_with('\'')).map_or(NoReceiver, To);
    }
    let union = split_on(s, '|');
    if union.len() > 1 {
        return only_one(union, |member| !is_absent(member));
    }
    // An intersection (`Club & { badge: string }`) has the members of all: where only object types written in place stand
    // beside one named type, that is the receiver. Two named types decide nothing.
    let intersection = split_on(s, '&');
    if intersection.len() > 1 {
        return only_one(intersection, |member| !member.starts_with('{'));
    }
    let Some(generic) = match_generic(s) else { return Bare };
    let name = parts_of(generic.name).last().unwrap_or("");
    // Python's own forms, in brackets only: `Optional<Club>` of Java is a container that is asked for its value.
    if generic.brackets && matches!(name, "Union" | "Optional") {
        return only_one(split_on(generic.body, ','), |member| !is_absent(member));
    }
    if is_wrapper(name) {
        // A lifetime (`MutexGuard<'_, Club>`) is no type.
        let is_lifetime = |argument: &str| argument.strip_prefix('\'').is_some_and(|name| !name.is_empty() && name.chars().all(is_word));
        return split_on(generic.body, ',').into_iter().find(|argument| !is_lifetime(argument)).map_or(NoReceiver, To);
    }
    To(generic.name)
}

/// The one type of several that counts.
fn only_one<'t>(mut types: Vec<&'t str>, counts: impl Fn(&str) -> bool) -> Peeled<'t> {
    types.retain(|one| counts(one));
    match types[..] {
        [one] => Peeled::To(one),
        _ => Peeled::NoReceiver,
    }
}

/// The text after one of the words and the white space behind it, where something is left.
pub fn without_word<'t>(text: &'t str, words: &[&str]) -> Option<&'t str> {
    let end = text.find(|c: char| !is_word(c))?;
    let rest = trim_start(&text[end..]);
    (words.contains(&&text[..end]) && rest.len() < text.len() - end && !rest.is_empty()).then_some(rest)
}

/// The text without a lifetime at its beginning (`'a mut Club`).
pub fn without_lifetime(text: &str) -> &str {
    let Some(name) = text.strip_prefix('\'') else { return text };
    let end = name.find(|c: char| !is_word(c)).unwrap_or(name.len());
    let rest = trim_start(&name[end..]);
    if end > 0 && rest.len() < name.len() - end {
        rest
    } else {
        text
    }
}

/// Go's `chan Club` and `<-chan Club`.
pub fn is_channel(s: &str) -> bool {
    let of = s.strip_prefix("<-").map_or(s, trim_start);
    of.strip_prefix("chan").is_some_and(|rest| !rest.starts_with(is_word))
}

/// `Store` of Visual Basic's `Store(Of Club)`.
fn basic_generic(s: &str) -> Option<&str> {
    let (name, rest) = s.split_at(s.find(|c: char| !is_word(c) && c != '.')?);
    let rest = trim_start(trim_start(rest).strip_prefix('(')?).strip_suffix(')')?;
    let mut after = rest.get(..2).filter(|of| of.eq_ignore_ascii_case("of")).map(|of| rest[of.len()..].chars())?;
    (!name.is_empty() && after.next().is_some_and(is_space) && after.next().is_some()).then_some(name)
}
