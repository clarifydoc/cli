//! A value that a program puts together from pieces, folded to one text as far as it is known: an address, the name of a table.
//!
//! A reader captures the pieces from its syntax as a `ValueExpr`. What is not known leaves a hole: `{club}` for a parameter,
//! `{env:NAME}` for an environment variable, `{}` for anything else. The linker reads all of them as one part of a path.

use std::cell::Cell;

use lookup::LookupMap;
use model::{trim, without_space};

use crate::index::Names;
use crate::records::Text;

/// The pieces of a value.
#[derive(Debug, Clone, PartialEq)]
pub enum ValueExpr<'t> {
    /// A text without its quotes.
    Literal(Text<'t>),
    Concat(Vec<ValueExpr<'t>>),
    Template(Vec<ValueExpr<'t>>),
    /// The parts of `a ?? b` and `a || b`, in their order.
    Coalesce(Vec<ValueExpr<'t>>),
    /// A name that a scope may bind.
    Name(Text<'t>),
    Parameter(Text<'t>),
    Environment(Text<'t>),
    /// Anything that is only known when it runs, as its source.
    Opaque(Text<'t>),
}

/// What the names in scope are bound to. Nothing for a name that has two different values.
pub type Scope<'t> = LookupMap<Text<'t>, Option<ValueExpr<'t>>>;

/// How a piece is written that is not known.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Unknown {
    /// `{}`.
    #[default]
    Hole,
    /// As its source.
    Keep,
    /// As `${…}`, for a later pass that knows more.
    Template,
}

/// How a value is folded. The default leaves `{env:NAME}` for the environment and `{}` for the rest.
#[derive(Clone, Copy, Default)]
pub struct FoldOptions<'o, 't> {
    pub params: Option<&'o Names<'t>>,
    /// Whether a name of the environment is left out, and not named.
    pub collapse_environment: bool,
    pub opaque_call: Unknown,
    /// A name that nothing binds. It is never kept as it is.
    pub unknown_name: Unknown,
    /// Which sources stay `${…}` with [`Unknown::Template`]. All without it.
    pub keep_hole: Option<&'o dyn Fn(&str) -> bool>,
    pub max_depth: Option<usize>,
}

/// A folded value.
#[derive(Debug, Clone, PartialEq)]
pub struct Folded<'t> {
    /// Nothing where the value is bound to itself.
    pub text: Option<Text<'t>>,
    pub confidence: &'static str,
    pub had_hole: bool,
}

/// An address and the variable of the environment that holds what stands before it.
#[derive(Debug, Clone, PartialEq)]
pub struct AppUrl<'t> {
    pub url: Text<'t>,
    pub base_env: Option<Text<'t>>,
}

/// How many names and groups deep a value is followed.
const MAX_DEPTH: usize = 16;

/// How many parts are looked at for one value. Names bound to each other, each several times over, would else take for ever.
const MAX_PARTS: usize = 1 << 20;

/// Folds a value. A name is followed through the scope, over several hops.
///
// port: src/extractors/shared/value-resolver.ts#foldValue@33f5489a0130
pub fn fold_value<'t>(expression: &ValueExpr<'t>, scope: &Scope<'t>, options: FoldOptions<'_, 't>) -> Folded<'t> {
    fold_within(expression, scope, &options, options.max_depth.unwrap_or(MAX_DEPTH), &Cell::new(MAX_PARTS))
}

fn fold_within<'t>(value: &ValueExpr<'t>, scope: &Scope<'t>, options: &FoldOptions<'_, 't>, limit: usize, parts_left: &Cell<usize>) -> Folded<'t> {
    let mut fold = Fold { scope, options, limit, parts_left, followed: Vec::new(), has_hole: false, confidence: "EXTRACTED" };
    let text = fold.text_of(value, 0);
    Folded { text: text.map(Text::Owned), confidence: fold.confidence, had_hole: fold.has_hole }
}

struct Fold<'a, 't> {
    scope: &'a Scope<'t>,
    options: &'a FoldOptions<'a, 't>,
    limit: usize,
    /// How many more parts are looked at, over all the folds of one value.
    parts_left: &'a Cell<usize>,
    /// The names that are being followed.
    followed: Vec<&'a str>,
    has_hole: bool,
    confidence: &'static str,
}

impl<'a, 't> Fold<'a, 't> {
    fn hole(&mut self, text: String) -> Option<String> {
        self.has_hole = true;
        if self.confidence == "EXTRACTED" {
            self.confidence = "INFERRED";
        }
        Some(text)
    }

    /// The text of a value. It calls itself for the parts of a group and for what a name is bound to, at most `limit` deep and for
    /// [`MAX_PARTS`] parts in all.
    fn text_of(&mut self, value: &'a ValueExpr<'t>, depth: usize) -> Option<String> {
        if depth > self.limit {
            return self.hole("{}".to_string());
        }
        self.parts_left.set(self.parts_left.get().checked_sub(1)?);
        match value {
            ValueExpr::Literal(text) => Some(text.to_string()),
            ValueExpr::Concat(parts) => parts.iter().map(|part| self.text_of(part, depth + 1)).collect(),
            ValueExpr::Template(parts) => {
                let mut text = String::new();
                for part in parts {
                    // A template is still of use without one of its pieces.
                    let piece = self.text_of(part, depth + 1).or_else(|| self.hole("{}".to_string()));
                    text.push_str(&piece.unwrap_or_default());
                }
                Some(text)
            }
            ValueExpr::Coalesce(parts) => {
                // The first part that is all known, or else the first one that says anything. The holes of one part are none of another.
                let mut first = None;
                for part in parts {
                    let folded = fold_within(part, self.scope, self.options, self.limit - depth, self.parts_left);
                    if !folded.had_hole && folded.text.is_some() {
                        return folded.text.map(Text::into_owned);
                    }
                    first = first.or(folded.text);
                }
                first.and_then(|text| self.hole(text.into_owned()))
            }
            ValueExpr::Parameter(name) => self.hole(format!("{{{name}}}")),
            ValueExpr::Environment(name) => self.hole(if self.options.collapse_environment { String::new() } else { format!("{{env:{name}}}") }),
            ValueExpr::Opaque(source) => self.hole(match self.options.opaque_call {
                Unknown::Keep => source.to_string(),
                Unknown::Template if self.options.keep_hole.is_none_or(|keeps| keeps(source)) => format!("${{{}}}", without_space(source)),
                _ => "{}".to_string(),
            }),
            ValueExpr::Name(name) => self.bound(name, depth),
        }
    }

    fn bound(&mut self, name: &'a str, depth: usize) -> Option<String> {
        if self.options.params.is_some_and(|parameters| parameters.contains(name)) {
            return self.hole(format!("{{{name}}}"));
        }
        if self.followed.contains(&name) {
            return None;
        }
        match self.scope.get(name) {
            None => self.hole(if self.options.unknown_name == Unknown::Template { format!("${{{name}}}") } else { "{}".to_string() }),
            Some(None) => {
                self.confidence = "AMBIGUOUS";
                self.hole("{}".to_string())
            }
            Some(Some(value)) => {
                self.followed.push(name);
                let text = self.text_of(value, depth + 1);
                self.followed.pop();
                text
            }
        }
    }
}

/// A text without the quotes around it.
///
// port: src/extractors/shared/value-resolver.ts#unquote@4deec46ac9ef
pub fn unquote(text: &str) -> &str {
    let text = trim(text);
    let inside = ['\'', '"', '`'].into_iter().find_map(|quote| text.strip_prefix(quote)?.strip_suffix(quote));
    inside.unwrap_or(text)
}

/// A folded address without the base that it begins with, where that is not known, and the environment variable that holds the
/// base. A host that is written stays: the address is one of another system.
///
// port: src/extractors/shared/value-resolver.ts#toAppRelativeUrl@7860712ddf81
pub fn to_app_relative_url<'t>(text: &'t str) -> AppUrl<'t> {
    let text = trim(text);
    if let Some((name, path)) =
        text.strip_prefix("{env:").and_then(|rest| rest.split_once('}')).filter(|(name, path)| !name.is_empty() && path.starts_with('/'))
    {
        return AppUrl { url: path.into(), base_env: Some(name.into()) };
    }
    AppUrl { url: text.strip_prefix("{}").filter(|path| path.starts_with('/')).unwrap_or(text).into(), base_env: None }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(text: &str) -> ValueExpr<'_> {
        ValueExpr::Name(text.into())
    }

    fn literal(text: &str) -> ValueExpr<'_> {
        ValueExpr::Literal(text.into())
    }

    fn fold(value: &ValueExpr, bound: &[(&str, Option<ValueExpr>)], options: FoldOptions) -> (Option<String>, &'static str, bool) {
        let mut scope = Scope::new();
        for (name, value) in bound {
            scope.insert((*name).into(), value.clone());
        }
        let folded = fold_value(value, &scope, options);
        (folded.text.map(Text::into_owned), folded.confidence, folded.had_hole)
    }

    fn known(text: &str) -> (Option<String>, &'static str, bool) {
        (Some(text.to_string()), "EXTRACTED", false)
    }

    fn holed(text: &str) -> (Option<String>, &'static str, bool) {
        (Some(text.to_string()), "INFERRED", true)
    }

    #[test]
    fn a_name_is_followed_over_several_hops() {
        let bound = [
            ("url", Some(ValueExpr::Concat(vec![name("base"), literal("/clubs")]))),
            ("base", Some(literal("/api"))),
            ("two", None),
            ("own", Some(name("own"))),
        ];
        assert_eq!(fold(&name("url"), &bound, FoldOptions::default()), known("/api/clubs"));
        assert_eq!(fold(&name("other"), &bound, FoldOptions::default()), holed("{}"));
        assert_eq!(fold(&name("other"), &bound, FoldOptions { unknown_name: Unknown::Template, ..FoldOptions::default() }), holed("${other}"));
        assert_eq!(fold(&name("two"), &bound, FoldOptions::default()), (Some("{}".to_string()), "AMBIGUOUS", true));
        assert_eq!(fold(&name("own"), &bound, FoldOptions::default()), (None, "EXTRACTED", false));
        assert_eq!(fold(&ValueExpr::Concat(vec![literal("a"), name("own")]), &bound, FoldOptions::default()).0, None);
        assert_eq!(fold(&ValueExpr::Template(vec![literal("a"), name("own")]), &bound, FoldOptions::default()), holed("a{}"));
    }

    #[test]
    fn names_that_stand_for_each_other_many_times_come_to_an_end() {
        let many = |value: fn(Vec<ValueExpr<'static>>) -> ValueExpr<'static>| [("club", Some(value(vec![name("club"); 12])))];
        assert_eq!(fold(&name("club"), &many(ValueExpr::Coalesce), FoldOptions::default()), holed("{}"));
        let names: Vec<String> = (0..16).map(|at| format!("club{at}")).collect();
        let bound: Vec<_> = names.windows(2).map(|two| (&*two[0], Some(ValueExpr::Concat(vec![name(&two[1]); 12])))).collect();
        assert_eq!(fold(&name("club0"), &bound, FoldOptions::default()).0, None);
    }

    #[test]
    fn what_is_not_known_leaves_a_hole() {
        let club = ValueExpr::Opaque("this . club".into());
        assert_eq!(fold(&club, &[], FoldOptions::default()), holed("{}"));
        assert_eq!(fold(&club, &[], FoldOptions { opaque_call: Unknown::Keep, ..FoldOptions::default() }), holed("this . club"));
        assert_eq!(fold(&club, &[], FoldOptions { opaque_call: Unknown::Template, ..FoldOptions::default() }), holed("${this.club}"));
        assert_eq!(
            fold(&club, &[], FoldOptions { opaque_call: Unknown::Template, keep_hole: Some(&|source| source == "club"), ..FoldOptions::default() }),
            holed("{}")
        );
        assert_eq!(fold(&ValueExpr::Environment("API".into()), &[], FoldOptions::default()), holed("{env:API}"));
        assert_eq!(fold(&ValueExpr::Environment("API".into()), &[], FoldOptions { collapse_environment: true, ..FoldOptions::default() }), holed(""));
        assert_eq!(fold(&ValueExpr::Parameter("club".into()), &[], FoldOptions::default()), holed("{club}"));
        let params: Names = ["club".into()].into_iter().collect();
        assert_eq!(fold(&name("club"), &[("club", None)], FoldOptions { params: Some(&params), ..FoldOptions::default() }), holed("{club}"));
    }

    #[test]
    fn the_known_part_of_several_wins() {
        let or = |parts: &[ValueExpr<'static>]| ValueExpr::Coalesce(parts.to_vec());
        let environment = ValueExpr::Environment("API".into());
        assert_eq!(fold(&or(&[environment.clone(), literal("/api")]), &[], FoldOptions::default()), known("/api"));
        assert_eq!(fold(&or(&[environment, name("club")]), &[], FoldOptions::default()), holed("{env:API}"));
        assert_eq!(fold(&or(&[]), &[], FoldOptions::default()).0, None);
        assert_eq!(fold(&or(&[name("two"), name("club")]), &[("two", None)], FoldOptions::default()), holed("{}"));
    }

    #[test]
    fn a_value_is_followed_so_deep() {
        let deep = |levels: usize| (0..levels).fold(literal("a"), |inside, _| ValueExpr::Concat(vec![inside]));
        assert_eq!(fold(&deep(16), &[], FoldOptions::default()), known("a"));
        assert_eq!(fold(&deep(17), &[], FoldOptions::default()), holed("{}"));
        assert_eq!(fold(&ValueExpr::Coalesce(vec![deep(16)]), &[], FoldOptions::default()), known("a"));
        assert_eq!(fold(&ValueExpr::Concat(vec![ValueExpr::Coalesce(vec![deep(16)])]), &[], FoldOptions::default()), holed("{}"));
    }

    #[test]
    fn a_base_that_is_not_known_is_left_out() {
        let url = |text| {
            let AppUrl { url, base_env } = to_app_relative_url(text);
            (url, base_env)
        };
        assert_eq!(url(" {env:API}/clubs "), ("/clubs".into(), Some("API".into())));
        assert_eq!(url("{}/clubs"), ("/clubs".into(), None));
        for text in ["{env:API}clubs", "{env:}/clubs", "{}clubs", "https://clubs.example.com/a", "/a/{env:API}/b"] {
            assert_eq!(url(text), (text.into(), None));
        }
    }

    #[test]
    fn a_text_loses_its_quotes() {
        assert_eq!([" 'club' ", "\"a'", "`a`", "'", "''"].map(unquote), ["club", "\"a'", "a", "'", ""]);
    }
}
