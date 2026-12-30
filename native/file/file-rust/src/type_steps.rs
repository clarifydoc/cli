//! Types as they are written, and what a member call, an index or a loop makes of them: `Arc<Mutex<Club>>`, `clubs.iter()`.

use std::borrow::Cow;

use js_regex::js_regex;
use lookup::LookupMap;
use model::{closing, split_top_level, trim, trim_start, Hidden, Split};

const NOTHING: Hidden<'static> = Hidden::strings("", "");

/// `& 'a mut Vec<Club>` is a `Vec<Club>`.
///
// port: src/extractors/plugins/rust/element-types.ts#bare@3cc7827a71d9
pub fn bare(of: &str) -> &str {
    let of = trim(of);
    if !of.starts_with(['&', '*', 'm', 'd']) {
        return of;
    }
    let marks = js_regex!(r"^(?:&\s*(?:'\w+\s+)?(?:mut\s+)?|\*(?:const|mut)\s+|mut\s+|dyn\s+)+").exec(of, 0);
    marks.map_or(of, |marks| trim(&of[marks.end()..]))
}

/// A type with arguments: the last part of its name, and them. `[Club]` and `[Club; 3]` are a `Slice` of `Club`.
///
// port: src/extractors/plugins/rust/element-types.ts#generic@da2605a8a2b0
// port: src/extractors/plugins/rust/element-types.ts#topLevel@84bc9ccda503
// port: src/extractors/plugins/rust/element-types.ts#splitTop@23226a164136
fn generic(of: &str) -> Option<(&str, Vec<&str>)> {
    let of = bare(of);
    let by = Split { brackets: "<>()[]", quotes: "", trim: true, ..Split::default() };
    if let Some(inner) = of.strip_prefix('[') {
        let inner = inner.rfind(']').map_or_else(|| inner.char_indices().next_back().map_or("", |(at, _)| &inner[..at]), |end| &inner[..end]);
        let item = split_top_level(inner, Split { separator: ';', tail: model::Tail::Keep, ..by }).first().copied().unwrap_or_default();
        return Some(("Slice", vec![item]));
    }
    if !of.ends_with('>') {
        return None;
    }
    let found = js_regex!(r"^((?:[A-Za-z_]\w*::)*([A-Za-z_]\w*))\s*<(.*)>$", "s").exec(of, 0)?;
    Some((&of[found.span(2)?], split_top_level(&of[found.span(3)?], by)))
}

/// What pointers point to: `Arc<Club>` is a `Club`.
///
// port: src/extractors/plugins/rust/element-types.ts#deref@5db8efe70cdf
// port: src/extractors/plugins/rust/element-types.ts#SMART@698d60af427f
pub fn deref(of: &str) -> &str {
    let mut of = bare(of);
    for _ in 0..4 {
        match generic(of) {
            Some(("Arc" | "Rc" | "Box" | "Cow", arguments)) if !arguments.is_empty() => of = bare(arguments[0]),
            _ => break,
        }
    }
    of
}

/// Types that are no class of a project.
// port: src/extractors/plugins/rust/element-types.ts#NOT_CLASSES@c150b26b56ff
const NOT_CLASSES: [&str; 38] = [
    "String", "str", "bool", "char", "u8", "u16", "u32", "u64", "u128", "usize", "i8", "i16", "i32", "i64", "i128", "isize", "f32", "f64", "Value", "Vec",
    "Option", "Result", "HashMap", "HashSet", "BTreeMap", "BTreeSet", "VecDeque", "Self", "Box", "Arc", "Rc", "Mutex", "RwLock", "RefCell", "Cell", "Iter",
    "Pair", "Unit",
];

/// The class whose members a call on a value of a type reaches: `Club`, `Arc<Club>`, `model::Club`.
///
// port: src/extractors/plugins/rust/element-types.ts#classOfType@ee9d1991fa76
pub fn class_of(of: &str) -> Option<&str> {
    let of = deref(of);
    let head = if generic(of).is_some() { trim(&of[..of.find('<').unwrap_or(of.len())]) } else { of };
    let is_name = js_regex!(r"^(?:[A-Za-z_]\w*::)*[A-Z]\w*$").test(head);
    (is_name && !NOT_CLASSES.contains(&leaf(head))).then_some(of)
}

fn leaf(path: &str) -> &str {
    path.rsplit("::").next().unwrap_or(path)
}

/// What a loop over a value hands out.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Yield<'t> {
    One(&'t str),
    /// The item stands behind its key or its place.
    Pair(&'t str),
}

impl<'t> Yield<'t> {
    pub fn item(self) -> &'t str {
        let (Yield::One(item) | Yield::Pair(item)) = self;
        item
    }
}

// port: src/extractors/plugins/rust/element-types.ts#yieldOf@50b30c4ac8f2
pub fn yield_of(of: &str) -> Option<Yield<'_>> {
    let (name, arguments) = generic(deref(of))?;
    let argument = |at: usize| arguments.get(at).copied().filter(|item| !item.is_empty());
    match name {
        "Vec" | "VecDeque" | "HashSet" | "BTreeSet" | "BinaryHeap" | "Slice" | "LinkedList" | "Iter" => argument(0).map(Yield::One),
        "HashMap" | "BTreeMap" | "IndexMap" => argument(1).map(Yield::Pair),
        "Pair" => argument(0).map(Yield::Pair),
        _ => None,
    }
}

/// The type of what a member of a value gives.
///
// port: src/extractors/plugins/rust/element-types.ts#stepType@04dd1430f714
// port: src/extractors/plugins/rust/element-types.ts#ITERATORS@71c89da861b6
// port: src/extractors/plugins/rust/element-types.ts#KEEPING@551f16d7dd5e
// port: src/extractors/plugins/rust/element-types.ts#ITEM_OUT@58dccb809b5a
pub fn step<'t>(of: &'t str, member: &str) -> Option<Cow<'t, str>> {
    let of = deref(of);
    let (name, arguments) = generic(of)?;
    // The TypeScript prints a missing argument.
    let made = |outer: &str, at: usize| Some([outer, "<", arguments.get(at).copied().unwrap_or("undefined"), ">"].concat().into());
    let first = || arguments.first().map(|of| (*of).into());
    let is_iterator = matches!(member, "iter" | "iter_mut" | "into_iter" | "drain" | "values" | "values_mut" | "into_values");
    if let Some(yields) = yield_of(of).filter(|_| is_iterator) {
        return match yields {
            Yield::One(item) => Some(["Iter<", item, ">"].concat().into()),
            Yield::Pair(_) if name == "Pair" => Some(of.into()),
            Yield::Pair(item) => Some(["Pair<", item, ">"].concat().into()),
        };
    }
    if name == "Iter" || name == "Pair" {
        return match member {
            "filter" | "skip" | "take" | "rev" | "cloned" | "copied" | "peekable" | "skip_while" | "take_while" | "chain" | "step_by" | "inspect"
            | "by_ref" | "into_iter" | "iter" | "iter_mut" => Some(of.into()),
            "enumerate" if name == "Iter" => made("Pair", 0),
            "next" | "last" | "nth" | "find" | "max" | "min" | "max_by_key" | "min_by_key" | "max_by" | "min_by" | "next_back" | "peek" if name == "Iter" => {
                made("Option", 0)
            }
            _ => None,
        };
    }
    match (name, member) {
        (
            "Vec" | "VecDeque" | "Slice" | "BinaryHeap",
            "get" | "get_mut" | "first" | "last" | "first_mut" | "last_mut" | "pop" | "pop_front" | "pop_back" | "front" | "back" | "front_mut" | "back_mut"
            | "peek",
        ) => made("Option", 0),
        ("HashMap" | "BTreeMap" | "IndexMap", "get" | "get_mut" | "remove") => made("Option", 1),
        ("Option", "unwrap" | "expect" | "unwrap_or_default" | "unwrap_unchecked") => first(),
        ("Option", "as_ref" | "as_mut" | "as_deref" | "as_deref_mut" | "cloned" | "copied" | "take" | "clone") => Some(of.into()),
        ("Result", "unwrap" | "expect" | "unwrap_or_default") => first(),
        ("Mutex" | "RwLock", "lock" | "read" | "write" | "try_lock" | "try_read" | "try_write" | "get_mut") => made("Result", 0),
        ("RefCell", "borrow" | "borrow_mut") => first(),
        (_, "clone" | "as_ref" | "as_mut" | "borrow" | "to_owned") => Some(of.into()),
        _ => None,
    }
}

/// What an `Option` or a `Result` holds.
pub fn payload(of: &str) -> Option<&str> {
    match generic(deref(of))? {
        ("Option" | "Result", arguments) => arguments.first().copied(),
        _ => None,
    }
}

/// What a file says of the types of fields and of the results of its functions.
#[derive(Default)]
pub struct Stated<'t> {
    /// By the type and the field.
    pub fields: LookupMap<(&'t str, &'t str), &'t str>,
    pub results: LookupMap<&'t str, &'t str>,
}

/// Makes one type of another, and keeps its text where it is the text of the file.
fn next<'t>(of: Cow<'t, str>, make: impl for<'x> FnOnce(&'x str) -> Option<Cow<'x, str>>) -> Option<Cow<'t, str>> {
    match of {
        Cow::Borrowed(of) => make(of),
        Cow::Owned(of) => make(&of).map(|made| made.into_owned().into()),
    }
}

pub fn step_from<'t>(of: Cow<'t, str>, member: &str) -> Option<Cow<'t, str>> {
    next(of, |of| step(of, member))
}

impl<'t> Stated<'t> {
    pub fn field(&self, owner: &str, name: &str) -> Option<Cow<'t, str>> {
        self.fields.get(&(owner, name)).map(|of| (*of).into())
    }

    /// The type of an expression that is a path of fields and members of the standard library: `self.clubs[0]`,
    /// `self.shared.lock().unwrap()`, `make()?`. `own` is the type of `self`, `of_name` gives the type of another name.
    ///
    // port: src/extractors/plugins/rust/element-types.ts#exprType@ba83688adb9c
    // port: src/extractors/plugins/rust/element-types.ts#matching@82be91927224
    pub fn of(&self, expression: &str, own: Option<&'t str>, of_name: impl FnOnce(&str) -> Option<Cow<'t, str>>) -> Option<Cow<'t, str>> {
        let text = trim(expression);
        let text = js_regex!(r"^(?:&\s*(?:mut\s+)?|\*)+").exec(text, 0).map_or(text, |marks| trim(&text[marks.end()..]));
        let close = |open: usize| closing(text, open, NOTHING, model::BRACKETS);
        let head = js_regex!(r"^[A-Za-z_]\w*").exec(text, 0)?;
        let mut at = head.end();
        let name = &text[..at];
        let mut of = if name == "self" {
            own.map(Cow::Borrowed)
        } else if text[at..].starts_with('(') {
            at = close(at)? + 1;
            self.results.get(name).map(|of| (*of).into())
        } else {
            of_name(name)
        };
        while at < text.len() {
            let Some(held) = of.take_if(|of| !of.is_empty()) else { return None };
            let rest = &text[at..];
            if let Some(field) = js_regex!(r"^\s*\.\s*([A-Za-z_]\w*)\b(?!\s*\()").exec(rest, 0) {
                let owner = deref(&held);
                of = self.field(leaf(&owner[..owner.find('<').unwrap_or(owner.len())]), field.get(1)?);
                at += field.end();
            } else if let Some(member) = js_regex!(r"^\s*\.\s*([A-Za-z_]\w*)\s*(?:::<[^>]*>)?\s*\(").exec(rest, 0) {
                let end = close(at + member.end() - 1)?;
                of = step_from(held, member.get(1)?);
                at = end + 1;
            } else if trim_start(rest).starts_with('?') {
                of = next(held, |of| payload(of).map(Into::into));
                at += rest.find('?')? + 1;
            } else if rest.starts_with('[') {
                let end = close(at)?;
                of = next(held, |of| yield_of(of).map(|yields| yields.item().into()));
                at = end + 1;
            } else {
                return None;
            }
        }
        of
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_type_is_read_through_what_points_to_it() {
        assert_eq!(bare("& 'a mut  Vec<Club>"), "Vec<Club>");
        assert_eq!(deref("&std::sync::Arc<Box<dyn Store>>"), "Store");
        assert_eq!(generic("[Club; 3]"), Some(("Slice", vec!["Club"])));
        assert_eq!(generic("["), Some(("Slice", vec![""])));
        assert_eq!(generic("map::HashMap <u8, Vec<Club>>"), Some(("HashMap", vec!["u8", "Vec<Club>"])));
        assert_eq!(
            ["Arc<league::Club>", "Squad<Kit>", "Vec<Club>", "std::sync::Mutex", "u8", ""].map(class_of),
            [Some("league::Club"), Some("Squad<Kit>"), None, None, None, None]
        );
    }

    #[test]
    fn a_member_makes_another_type() {
        let after = |of: &'static str, members: &[&str]| members.iter().try_fold(Cow::from(of), |of, member| step_from(of, member)).map(Cow::into_owned);
        assert_eq!(after("&Vec<Club>", &["iter", "enumerate"]).as_deref(), Some("Pair<Club>"));
        assert_eq!(after("HashMap<u8, Club>", &["get", "unwrap", "clone"]), None);
        assert_eq!(after("HashMap<u8, Arc<Squad<Kit>>>", &["get", "unwrap", "clone"]).as_deref(), Some("Squad<Kit>"));
        assert_eq!(after("HashMap<u8, Club>", &["values", "next"]), None);
        assert_eq!(after("Arc<Mutex<Club>>", &["lock", "unwrap"]).as_deref(), Some("Club"));
        assert_eq!(after("Vec<>", &["first"]).as_deref(), Some("Option<undefined>"));
    }

    #[test]
    fn an_expression_has_a_type() {
        let mut stated = Stated::default();
        stated.fields.insert(("League", "clubs"), "Vec<Club>");
        stated.fields.insert(("Club", "kit"), "Kit");
        stated.results.insert("load", "Result<League, Error>");
        let of = |text: &str| stated.of(text, Some("League"), |name| (name == "club").then_some("&Club".into())).map(Cow::into_owned);
        assert_eq!(of("&mut self.clubs[a[0]].kit").as_deref(), Some("Kit"));
        assert_eq!(of("load(1, (2))?.clubs.first()").as_deref(), Some("Option<Club>"));
        assert_eq!(of("club").as_deref(), Some("&Club"));
        assert_eq!(of("club.kit.await"), None);
        assert_eq!(of("club + 1"), None);
        assert_eq!(of("other.kit"), None);
        assert_eq!(of("load(1"), None);
    }
}
