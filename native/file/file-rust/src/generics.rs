//! The heads of declarations: their type parameters, what bounds them, and what an `impl` is for.

use std::borrow::Cow;

use file_core::{line_without_comments_and_strings, split_list};
use file_program::Forms;
use js_regex::{built, js_regex, JsRegex};
use model::type_text::strip_angle_groups;
use model::{is_word, trim};

/// How many lines a head has.
const LONGEST: usize = 10;

/// What a declaration writes before its body.
pub struct Written {
    pub text: String,
    /// What ends it: `{` or `;`.
    pub end: Option<u8>,
}

/// The head of the declaration that begins on a line.
///
// port: src/extractors/plugins/rust/classes.ts#readHead@769efaab9c96
// port: src/extractors/plugins/rust/classes.ts#declarationHead@739803b082bb
pub fn head_of(forms: &Forms, row: usize) -> Written {
    let mut text = String::new();
    for line in forms.raw.iter().skip(row).take(LONGEST) {
        let has_any = line.text.contains(['"', '/']);
        let line: Cow<str> = if has_any { plain(line.text).into() } else { line.text.into() };
        let bytes = line.as_bytes();
        let mut depth = 0u32;
        for (at, byte) in bytes.iter().enumerate() {
            match byte {
                b'<' => depth += 1,
                b'>' if at == 0 || !matches!(bytes[at - 1], b'-' | b'=') => depth = depth.saturating_sub(1),
                b'{' | b';' if depth == 0 => {
                    text.push_str(&line[..at]);
                    return Written { text, end: Some(*byte) };
                }
                _ => {}
            }
        }
        text.push_str(&line);
        text.push(' ');
    }
    Written { text, end: None }
}

/// A line of a head without comments and strings. Its text gets into names of types, so a sign has as many blanks as it has
/// UTF-16 units.
fn plain(line: &str) -> String {
    let blanked = line_without_comments_and_strings(line, b"\"");
    if line.is_ascii() {
        return blanked;
    }
    let mut out = String::with_capacity(blanked.len());
    for (at, c) in line.char_indices() {
        if c.is_ascii() || blanked[at..].starts_with(c) {
            out.push_str(&blanked[at..at + c.len_utf8()]);
        } else {
            out.extend(std::iter::repeat_n(' ', c.len_utf16()));
        }
    }
    out
}

impl Written {
    /// It is the one of an enum or of a struct with named fields: a call makes none of it.
    ///
    // port: src/extractors/plugins/rust/classes.ts#builtByLiteralAlone@b5850462f406
    pub fn is_built_by_literal(&self) -> bool {
        if self.end != Some(b'{') {
            return false;
        }
        if js_regex!(r"\benum\s+\w").test(&*self.text) {
            return true;
        }
        if !js_regex!(r"\b(?:struct|union)\s+\w").test(&*self.text) {
            return false;
        }
        let text = self.text.replace("->", "");
        let text = js_regex!(r"\bwhere\b").exec(&*text, 0).map_or(&*text, |found| &text[..found.start()]);
        !js_regex!(r"\bpub\s*\([^)]*\)", "g").replace(&*strip_angle_groups(text), "").contains('(')
    }
}

/// The one trait that bounds each type parameter: a call on a value of the parameter reaches only its members.
#[derive(Debug, Default)]
pub struct Bounds(Vec<(String, String)>);

impl Bounds {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.0.iter().find(|(param, _)| param == name).map(|(_, bound)| &**bound)
    }

    // port: src/extractors/plugins/rust/classes.ts#genericBounds@32697407da29
    pub fn of(head: &str) -> Self {
        let mut raw: Vec<(&str, Vec<&str>)> = Vec::new();
        let mut add = |text| {
            let Some(told) = js_regex!(r"^\s*([A-Za-z_]\w*)\s*:(?!:)\s*(.+)$", "s").exec(text, 0) else { return };
            let (Some(param), Some(bound)) = (told.get(1), told.get(2)) else { return };
            if !param.starts_with(|c: char| c.is_ascii_uppercase()) {
                return;
            }
            let at = raw.iter().position(|(known, _)| *known == param).unwrap_or_else(|| {
                raw.push((param, Vec::new()));
                raw.len() - 1
            });
            raw[at].1.extend(split_bounds(bound));
        };
        let open = head.find('<');
        let place = top_level_word(head, "where");
        if let Some(open) = open.filter(|open| place.is_none_or(|place| *open < place)) {
            if let Some(close) = close_angle(head, open) {
                split_list(&head[open + 1..close]).into_iter().filter(|text| !js_regex!(r"^\s*const\b").test(*text)).for_each(&mut add);
            }
        }
        if let Some(place) = place {
            split_list(&head[place + "where".len()..]).into_iter().for_each(&mut add);
        }
        let one = |(param, mut bounds): (&str, Vec<&str>)| {
            bounds.retain(|bound| !is_marker(bound));
            let first = *bounds.first()?;
            bounds.iter().all(|bound| *bound == first).then(|| (param.to_owned(), first.to_owned()))
        };
        Bounds(raw.into_iter().filter_map(one).collect())
    }
}

/// A bound that says what a type can do in general, and never which members a call reaches.
// port: src/extractors/plugins/rust/classes.ts#MARKER_BOUNDS@2f49fe121444
fn is_marker(bound: &str) -> bool {
    let name = bound[..bound.find('<').unwrap_or(bound.len())].split("::").last();
    matches!(
        name.unwrap_or_default(),
        "Send"
            | "Sync"
            | "Sized"
            | "Unpin"
            | "Copy"
            | "Clone"
            | "Debug"
            | "Display"
            | "Default"
            | "PartialEq"
            | "Eq"
            | "PartialOrd"
            | "Ord"
            | "Hash"
            | "Serialize"
            | "Deserialize"
    )
}

/// `Send + ?Sized + Store<'a>`, without lifetimes.
///
// port: src/extractors/plugins/rust/classes.ts#splitBounds@043cc1feb13d
fn split_bounds(text: &str) -> Vec<&str> {
    let bytes = text.as_bytes();
    let (mut out, mut depth, mut start) = (Vec::new(), 0, 0);
    let mut add = |piece| {
        let bound: &str = trim(piece);
        let bound = bound.strip_prefix('?').unwrap_or(bound);
        if !bound.is_empty() && !bound.starts_with('\'') {
            out.push(bound);
        }
    };
    for (at, byte) in bytes.iter().enumerate() {
        match byte {
            b'<' | b'(' => depth += 1,
            b'>' if at == 0 || bytes[at - 1] != b'-' => depth -= 1,
            b')' => depth -= 1,
            b'+' if depth == 0 => {
                add(&text[start..at]);
                start = at + 1;
            }
            _ => {}
        }
    }
    add(&text[start..]);
    out
}

// port: src/extractors/plugins/rust/classes.ts#closeAngle@77fc7c72c672
fn close_angle(text: &str, open: usize) -> Option<usize> {
    let bytes = text.as_bytes();
    let mut depth = 0;
    (open..bytes.len()).find(|&at| {
        match bytes[at] {
            b'<' => depth += 1,
            b'>' if at == 0 || bytes[at - 1] != b'-' => {
                depth -= 1;
                return depth == 0;
            }
            _ => {}
        }
        false
    })
}

/// Where a word stands outside of all brackets.
///
// port: src/extractors/plugins/rust/classes.ts#topLevelWord@691f44e280e4
fn top_level_word(text: &str, word: &str) -> Option<usize> {
    let bytes = text.as_bytes();
    let is_part = |at: Option<usize>| at.and_then(|at| bytes.get(at)).is_some_and(|byte| model::is_word_byte(*byte));
    let mut depth = 0;
    for (at, byte) in bytes.iter().enumerate() {
        match byte {
            b'<' | b'(' | b'[' => depth += 1,
            b')' | b']' => depth -= 1,
            b'>' if at == 0 || bytes[at - 1] != b'-' => depth -= 1,
            _ if depth == 0 && bytes[at..].starts_with(word.as_bytes()) && !is_part(at.checked_sub(1)) && !is_part(Some(at + word.len())) => return Some(at),
            _ => {}
        }
    }
    None
}

/// The parameters for types and constants that a declaration binds.
///
// port: src/extractors/plugins/rust/classes.ts#genericNames@1e21410d323d
pub fn names_of(head: &str) -> Vec<&str> {
    let open = if model::trim_start(head).starts_with('<') {
        head.find('<')
    } else {
        js_regex!(r"\b(?:struct|enum|trait|union|type)\s+[A-Za-z_]\w*\s*<").exec(head, 0).map(|found| found.end() - 1)
    };
    let list = open.and_then(|open| Some(&head[open + 1..close_angle(head, open)?]));
    list.map_or_else(Vec::new, names_in)
}

// port: src/extractors/plugins/rust/classes.ts#listNames@6e358e9b5c10
fn names_in(list: &str) -> Vec<&str> {
    split_list(list).into_iter().filter_map(|text| js_regex!(r"^\s*(?:const\s+)?([A-Za-z_]\w*)").first_group(text)).collect()
}

/// The parameters of a function and what bounds them, up to its body.
///
// port: src/extractors/plugins/rust/classes.ts#fnHead@059bae72e76d
pub fn function_head(head: &str, name: &str) -> String {
    let is_whole = |end: usize| head[end..].starts_with(is_word) != name.ends_with(is_word);
    let declares = |found: &js_regex::Match| head[found.end()..].starts_with(name) && is_whole(found.end() + name.len());
    let Some(at) = built!(JsRegex::new(r"\bfn\s+", "g")).match_all(head).find(declares).map(|found| found.start()) else { return String::new() };
    let behind = js_regex!(r"^fn\s+\w+\s*").replace(&head[at..], "");
    if behind.starts_with('<') {
        return behind;
    }
    top_level_word(&behind, "where").map_or_else(String::new, |place| behind[place..].to_owned())
}

/// A type with the bound of each type parameter in its place, and with `own` for `Self`. None: it stays as it is.
///
// port: src/extractors/plugins/rust/classes.ts#substitute@45ad92c54c4c
pub fn substituted(of: &str, bounds: &[&Bounds], own: Option<&str>) -> Option<String> {
    if bounds.iter().all(|bounds| bounds.is_empty()) && !of.contains("Self") {
        return None;
    }
    let mut is_changed = false;
    let out = js_regex!(r"(?<![\w:.])([A-Z]\w*)(?![\w:])", "g").replace_with(of, |found| {
        let name = found.as_str();
        let other = if name == "Self" { own } else { bounds.iter().find_map(|bounds| bounds.get(name)) };
        is_changed |= other.is_some();
        other.unwrap_or(name).to_owned()
    });
    is_changed.then_some(out)
}

/// The head of an `impl`.
#[derive(Debug)]
pub struct Impl {
    pub of: String,
    pub interface: Option<String>,
    pub bounds: Bounds,
    pub names: Vec<String>,
}

/// Whether a line begins an `impl`, and where its head goes on.
// port: src/extractors/plugins/rust/classes.ts#IMPL_RE@36b9dcd84e05
pub fn begins_impl(line: &str) -> Option<usize> {
    if !line.contains("impl") {
        return None;
    }
    js_regex!(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:unsafe\s+)?impl\b").exec(line, 0).map(|found| found.end())
}

impl Impl {
    /// None: it is for no type, as `impl<T: Store> Club for T`.
    ///
    // port: src/extractors/plugins/rust/classes.ts#parseImplHead@d42257eedfd2
    pub fn of(head: &str) -> Option<Impl> {
        let mut rest = trim(&head[begins_impl(head).unwrap_or(0)..]);
        let mut parameters = "";
        if rest.starts_with('<') {
            let close = close_angle(rest, 0)?;
            parameters = &rest[1..close];
            rest = trim(&rest[close + 1..]);
        }
        let mut place = "";
        if let Some(at) = top_level_word(rest, "where") {
            place = &rest[at + "where".len()..];
            rest = trim(&rest[..at]);
        }
        let (interface, own) = match top_level_word(rest, "for") {
            Some(at) => (Some(trim(&rest[..at])), trim(&rest[at + "for".len()..])),
            None => (None, rest),
        };
        // `impl !Send for Club` says that it is none.
        let interface = interface.filter(|name| !name.is_empty() && !name.starts_with('!'));
        let of = own_type(own)?;
        let is_param = |text: &&str| trim(text).split(|c| model::is_space(c) || c == ':' || c == '=').next() == Some(of);
        if split_list(parameters).iter().any(is_param) {
            return None;
        }
        Some(Impl {
            of: of.to_owned(),
            interface: interface.map(str::to_owned),
            bounds: Bounds::of(&["<", parameters, "> where ", place].concat()),
            names: names_in(parameters).into_iter().map(str::to_owned).collect(),
        })
    }
}

/// `&'a mut crate::league::Club<Kit>` is a `Club`.
///
// port: src/extractors/plugins/rust/classes.ts#selfTypeName@13d2d03b0c26
fn own_type(text: &str) -> Option<&str> {
    let text = js_regex!(r"^&\s*(?:'\w+\s+)?(?:mut\s+)?").exec(text, 0).map_or(text, |mark| &text[mark.end()..]);
    let text = js_regex!(r"^dyn\s+").exec(text, 0).map_or(text, |mark| &text[mark.end()..]);
    js_regex!(r"^((?:[A-Za-z_]\w*::)*[A-Za-z_]\w*)").first_group(trim(text))?.rsplit("::").next()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn head(text: &str) -> Written {
        with_forms(text, |forms| head_of(forms, 0))
    }

    #[test]
    fn a_head_ends_at_its_body() {
        let told = head("fn rank<const N: usize = { 1 }>(\n  a: u8, // {\n) -> u8 {");
        assert_eq!((&*told.text, told.end), ("fn rank<const N: usize = { 1 }>(   a: u8,      ) -> u8 ", Some(b'{')));
        assert_eq!(head("impl Rank/*\u{e9}\u{1f3c6}*/<\u{e9}> for Club {").text, "impl Rank       <\u{e9}> for Club ");
        assert_eq!(head("struct Club(u8);").end, Some(b';'));
        assert_eq!(head("struct Club").end, None);
    }

    #[test]
    fn a_literal_alone_makes_a_struct_with_names() {
        let is_so = |text| head(text).is_built_by_literal();
        assert!(is_so("enum Club {") && is_so("struct Club<F: Fn(u8) -> u8> where F: Fn(u8) {") && is_so("pub(crate) struct Club {"));
        assert!(!is_so("struct Club(u8) where A: B {") && !is_so("struct Club;") && !is_so("trait Club {"));
    }

    #[test]
    fn a_parameter_is_bounded_by_one_trait() {
        let of = |text: &str| Bounds::of(text).0.into_iter().map(|(param, bound)| param + "=" + &bound).collect::<Vec<_>>();
        assert_eq!(
            of("<R: Store<u8> + Send, T: ?Sized, const N: usize, F: Fn(u8) -> R> where T: Kit, T: Kit + 'static"),
            ["R=Store<u8>", "T=Kit", "F=Fn(u8) -> R"]
        );
        assert_eq!(of("fn a() where R: Store + Kit, S: Clone, a: Kit"), [""; 0]);
        assert_eq!(names_of("struct Club<T: Kit, const N: usize> {"), ["T", "N"]);
        // The quote of a lifetime opens a text for the TypeScript.
        assert_eq!(names_of("struct Club<'a, T: Kit, const N: usize> {"), [""; 0]);
        assert_eq!(names_of("struct Club(Vec<u8>)"), [""; 0]);
        assert_eq!(function_head("pub fn rank<T>(a: T) where T: Kit ", "rank"), "<T>(a: T) where T: Kit ");
        assert_eq!(function_head("fn ranked() fn rank(a: Vec<u8>) -> u8 where T: Kit", "rank"), "where T: Kit");
    }

    #[test]
    fn a_type_is_written_with_its_bounds() {
        let bounds = Bounds::of("<R: Store>");
        let of = |text| substituted(text, &[&bounds], Some("Club"));
        assert_eq!(of("Arc<R>").as_deref(), Some("Arc<Store>"));
        assert_eq!(of("Option<Self>").as_deref(), Some("Option<Club>"));
        assert_eq!((of("R::Item"), of("Vec<Kit>")), (None, None));
    }

    #[test]
    fn an_impl_is_for_a_type() {
        let of = |text| Impl::of(text).map(|told| (told.of, told.interface));
        let told = |of: &str, interface: Option<&str>| Some((of.to_owned(), interface.map(str::to_owned)));
        assert_eq!(of("impl<'a, T> league::Rank<T> for &'a mut kit::Club<T> where T: Kit "), told("Club", Some("league::Rank<T>")));
        assert_eq!(of("unsafe impl !Send for Club"), told("Club", None));
        assert_eq!(of("impl dyn Store"), told("Store", None));
        assert_eq!((of("impl<T: Kit> Rank for T"), of("impl Rank for (u8, u8)")), (None, None));
    }
}
