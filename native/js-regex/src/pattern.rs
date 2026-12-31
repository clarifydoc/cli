//! One compiled pattern, and the search with it.

use crate::facts::{after_start, facts, Whole};
use crate::fold::without_case;
use crate::halves::{halved, Halved};
use crate::repeat::without_counts;
use crate::scan::{ByteSet, Needles};
use crate::text::Text;
use crate::tree::{read, Set, Tree};
use crate::walk::{starts_line, Spans, Walk, Walked, MOST_GROUPS, NOWHERE};
use std::ops::Range;
use std::sync::OnceLock;

/// A match: the place in the text and each group's.
#[derive(Clone, Debug)]
pub struct Match<'t> {
    text: &'t str,
    range: Range<usize>,
    groups: Groups,
}

/// The place of each group, `NOWHERE` for one that took no part. Up to twelve are kept without an allocation.
#[derive(Clone, Debug)]
enum Groups {
    /// So many, and none took part.
    None(usize),
    Few(usize, Spans),
    Many(Box<[(usize, usize)]>),
}

impl Groups {
    fn of(captures: &[Option<Range<usize>>]) -> Groups {
        let span = |range: &Option<Range<usize>>| range.as_ref().map_or(NOWHERE, |r| (r.start, r.end));
        if captures.len() > MOST_GROUPS {
            return Groups::Many(captures.iter().map(span).collect());
        }
        let mut spans = [NOWHERE; MOST_GROUPS];
        spans.iter_mut().zip(captures).for_each(|(own, range)| *own = span(range));
        Groups::Few(captures.len(), spans)
    }

    fn all(&self) -> &[(usize, usize)] {
        match self {
            Groups::None(count) => &[NOWHERE; MOST_GROUPS][..*count],
            Groups::Few(count, spans) => &spans[..*count],
            Groups::Many(spans) => spans,
        }
    }
}

impl<'t> Match<'t> {
    pub fn start(&self) -> usize {
        self.range.start
    }

    pub fn end(&self) -> usize {
        self.range.end
    }

    pub fn range(&self) -> Range<usize> {
        self.range.clone()
    }

    pub fn is_empty(&self) -> bool {
        self.range.is_empty()
    }

    /// The whole text the match was found in.
    pub fn input(&self) -> &'t str {
        self.text
    }

    /// `m[0]`
    pub fn as_str(&self) -> &'t str {
        &self.text[self.range()]
    }

    /// `m[group]`: None for a group that took no part (`undefined` in JavaScript) and for one the pattern lacks.
    pub fn get(&self, group: usize) -> Option<&'t str> {
        self.span(group).map(|range| &self.text[range])
    }

    /// The first of these groups that took part: `m[1] ?? m[2]`, for what can be written in one of several quotes.
    // port: src/extractors/plugins/shared/sql-string-sources.ts#captured@4e3094971cc6
    pub fn first_of(&self, groups: std::ops::RangeInclusive<usize>) -> Option<&'t str> {
        groups.into_iter().find_map(|group| self.get(group))
    }

    /// `m.indices[group]`, in bytes.
    pub fn span(&self, group: usize) -> Option<Range<usize>> {
        match group {
            0 => Some(self.range()),
            _ => self.groups.all().get(group - 1).filter(|&&span| span != NOWHERE).map(|&(from, to)| from..to),
        }
    }

    /// `m.groups[name]`. The names belong to the pattern the match came from.
    pub fn name(&self, re: &JsRegex, name: &str) -> Option<&'t str> {
        re.names.iter().filter(|(own, _)| own == name).find_map(|&(_, group)| self.get(group))
    }

    pub fn group_count(&self) -> usize {
        self.groups.all().len()
    }
}

/// Why a pattern was not compiled.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Error(String);

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// A pattern of JavaScript, compiled. It keeps no position: where JavaScript reads `lastIndex`, a call here is given
/// the place to search from.
#[derive(Debug)]
pub struct JsRegex {
    source: Box<str>,
    flags: Box<str>,
    global: bool,
    sticky: bool,
    names: Vec<(String, usize)>,
    groups: usize,
    /// `Tree::counts`: a text with characters past U+FFFF is searched in halves.
    counts: bool,
    /// What `regress` is given: the pattern and its flags, without the forms it runs otherwise than JavaScript.
    given: (Box<str>, Box<str>),
    /// The pattern, searched for by `regress`; made when it is first needed.
    searched: OnceLock<regress::Regex>,
    /// The pattern, tried at one position only; made when it is first needed.
    anchored: OnceLock<regress::Regex>,
    plan: Plan,
}

/// How the places where a match can begin are found.
#[derive(Debug, Default)]
struct Plan {
    /// The pattern matches nowhere.
    never: bool,
    /// The characters a match can have at least.
    least: usize,
    /// For a pattern with `^` in one of its ways, `(?:^|,)…`: the start of the text is tried by itself, and the rest is
    /// said of the other ways.
    opening: Option<Opening>,
    first: Option<(Set, ByteSet)>,
    second: Option<ByteSet>,
    before: Option<ByteSet>,
    /// Texts one of which every match holds.
    needles: Option<Needles>,
    /// How far from the start of a match the needles stand.
    needles_at: Option<usize>,
    /// Such texts close to the start of a match, and the characters it can have before them.
    near: Option<(Needles, ByteSet)>,
    whole: Option<Whole>,
    /// The `i` flag, with which the texts are in small letters.
    any_case: bool,
    /// Asked before `regress`.
    walk: Option<Walk>,
    /// A match begins at the start of the text, or of a line with `m`.
    start: Start,
}

/// The characters a match at the start of the text can begin with, when they are known.
#[derive(Debug)]
struct Opening(Option<ByteSet>);

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Start {
    #[default]
    Anywhere,
    Text,
    Line,
}

impl Plan {
    fn new(tree: &Tree, flags: &str) -> Plan {
        let any_case = flags.contains('i');
        let set = |set: Set| ByteSet::of(|b| set.holds(b));
        let all = facts(&tree.items, any_case);
        let lines = flags.contains('m');
        let later = if lines { None } else { after_start(&tree.items) };
        let start = match all.at_start {
            true if lines => Start::Line,
            true => Start::Text,
            false => Start::Anywhere,
        };
        let later = later.filter(|later| *later != tree.items);
        let opening = later.is_some().then(|| Opening(all.first.map(set)));
        let own = later.map_or_else(|| all.clone(), |later| facts(&later, any_case));
        let needles = |texts: Vec<String>| Needles::new(texts.into_iter().map(|t| t.into_bytes().into()).collect(), any_case);
        let needles_at = own.texts.as_ref().and_then(|t| t.at);
        // Texts at a known distance tell the place by themselves.
        let near = own.near.filter(|_| needles_at.is_none());
        let same = near.is_some() && near == own.texts;
        Plan {
            never: all.never,
            least: all.least,
            opening,
            first: own.first.map(|f| (f, set(f))),
            second: own.second.map(set),
            before: own.before.map(set),
            whole: own.whole.filter(|_| tree.groups <= MOST_GROUPS && own.first.is_some()),
            needles: own.texts.filter(|_| !same).map(|t| needles(t.texts)),
            needles_at,
            near: near.map(|t| (needles(t.texts), set(t.after))),
            any_case,
            walk: Walk::new(tree, flags),
            start,
        }
    }

    /// Whether the places are tried one by one: more is known of them than a search by `regress` asks.
    fn tries_places(&self) -> bool {
        self.start != Start::Anywhere || self.before.is_some() || self.second.is_some() || self.near.is_some()
    }

    /// Whether a match can begin at `at`, as far as the characters around it tell.
    #[inline]
    fn may_begin(&self, text: &[u8], at: usize) -> bool {
        if let (0, Some(Opening(first))) = (at, &self.opening) {
            return first.as_ref().is_none_or(|first| text.first().is_some_and(|&b| first.holds(b)));
        }
        self.first.as_ref().is_none_or(|(_, first)| text.get(at).is_some_and(|&b| first.holds(b)))
            && self.second.as_ref().is_none_or(|second| text.get(at + 1).is_some_and(|&b| second.holds(b) || text[at] >= 128))
            && self.before.as_ref().is_none_or(|before| at == 0 || before.holds(text[at - 1]))
    }
}

/// A pattern that begins with `^` is tried once however long the text is, so only a text no longer than this is
/// searched for its needles first.
const SHORT: usize = 256;

impl JsRegex {
    /// Compiles a pattern as `new RegExp(source, flags)` does. Call `js_regex!` for a pattern that is written in the
    /// code and `dynamic` for one built while running: both compile it once.
    pub fn new(source: &str, flags: &str) -> Result<JsRegex, Error> {
        let tree = tree_of(source, flags)?;
        let plan = Plan::new(&tree, flags);
        Self::build(source, flags, tree, plan)
    }

    /// The pattern run by `regress` alone, without what this module knows of it: the other side of a comparison.
    #[doc(hidden)]
    pub fn plain(source: &str, flags: &str) -> Result<JsRegex, Error> {
        Self::build(source, flags, tree_of(source, flags)?, Plan::default())
    }

    fn build(source: &str, flags: &str, tree: Tree, plan: Plan) -> Result<JsRegex, Error> {
        let given = given(source, flags, &tree)?;
        let re = JsRegex {
            source: source.into(),
            flags: flags.into(),
            global: flags.contains('g'),
            sticky: flags.contains('y'),
            names: tree.names,
            groups: tree.groups,
            counts: tree.counts,
            given,
            searched: OnceLock::new(),
            anchored: OnceLock::new(),
            plan,
        };
        // One of the two is compiled here, so that a wrong pattern is refused here.
        let anchored = re.sticky || re.plan.needles_at.is_some() || re.plan.tries_places();
        let compiled = re.compile(if anchored { Search::Anchored } else { re.start_search() })?;
        let _ = if anchored { &re.anchored } else { &re.searched }.set(compiled);
        Ok(re)
    }

    /// Compiles for `regress`. A start search other than its own comes from a second pattern: a class for a set, and `^`
    /// for one position. `^` itself is not put into the pattern, so that it keeps its meaning at any place, with what
    /// stands before it in sight.
    fn compile(&self, search: Search) -> Result<regress::Regex, Error> {
        let compiled = |source: &str, flags: &str| {
            let mut tree = regress::backends::try_parse(source.chars().map(u32::from), flags.into()).map_err(|e| Error(e.to_string()))?;
            regress::backends::optimize(&mut tree);
            Ok(regress::backends::emit(&tree))
        };
        let mut regex = compiled(&self.given.0, &self.given.1)?;
        match search {
            Search::Own => {}
            Search::First(first) => regex.start_pred = compiled(&class_of(first), "u")?.start_pred,
            Search::Anchored => regex.start_pred = compiled("^", "")?.start_pred,
        }
        Ok(regex.into())
    }

    fn start_search(&self) -> Search {
        self.plan.first.as_ref().map_or(Search::Own, |(first, _)| Search::First(*first))
    }

    /// Whether the module's own matcher is asked before `regress`, for a comparison's figures.
    #[doc(hidden)]
    pub fn is_walked(&self) -> bool {
        self.plan.walk.is_some()
    }

    pub fn source(&self) -> &str {
        &self.source
    }

    pub fn flags(&self) -> &str {
        &self.flags
    }

    pub fn is_global(&self) -> bool {
        self.global
    }

    pub(crate) fn has_names(&self) -> bool {
        !self.names.is_empty()
    }

    pub(crate) fn group_count(&self) -> usize {
        self.groups
    }

    /// `re.exec(text)` with `lastIndex` at `from`: the first match that begins there or later, and with the `y` flag
    /// the one that begins there. A `from` past the end finds nothing, one inside a character counts as the next.
    pub fn exec<'t>(&self, text: impl Into<Text<'t>>, from: usize) -> Option<Match<'t>> {
        let text = text.into();
        if self.sticky {
            self.exec_at(text, from)
        } else {
            self.search(text, self.halved(text).as_ref(), from)
        }
    }

    /// The text in halves, when this pattern has to be run on it so.
    pub(crate) fn halved(&self, text: Text) -> Option<Halved> {
        (self.counts && !text.is_ascii()).then(|| Halved::new(text.as_str())).flatten()
    }

    /// `exec` where `halved` was asked before.
    pub(crate) fn exec_in<'t>(&self, text: Text<'t>, halves: Option<&Halved>, from: usize) -> Option<Match<'t>> {
        if !self.sticky {
            return self.search(text, halves, from);
        }
        let at = text.boundary(from)?;
        self.may_match(text, at).then(|| self.walked(text, at).unwrap_or_else(|| self.run(Search::Anchored, text, halves, at))).flatten()
    }

    /// `re.test(text)`, from the start.
    pub fn test<'t>(&self, text: impl Into<Text<'t>>) -> bool {
        self.exec(text, 0).is_some()
    }

    /// `re.test(text)` with `lastIndex` at `from`.
    pub fn is_match_from<'t>(&self, text: impl Into<Text<'t>>, from: usize) -> bool {
        self.exec(text, from).is_some()
    }

    /// `re.exec(text)[1]`: the first group of the first match.
    pub fn first_group<'t>(&self, text: impl Into<Text<'t>>) -> Option<&'t str> {
        self.exec(text, 0)?.get(1)
    }

    /// `text.replace(re, "")` of a pattern that begins with `^`: the text without what it takes there.
    pub fn strip_start<'t>(&self, text: &'t str) -> &'t str {
        self.exec(text, 0).map_or(text, |found| {
            debug_assert_eq!(found.start(), 0, "the pattern begins with `^`");
            &text[found.end()..]
        })
    }

    /// The match that begins at `at`, as a pattern with the `y` flag finds it. A try that fails reads no further than
    /// the pattern does from there.
    pub fn exec_at<'t>(&self, text: impl Into<Text<'t>>, at: usize) -> Option<Match<'t>> {
        let text = text.into();
        let at = text.boundary(at)?;
        if !self.may_match(text, at) {
            return None;
        }
        self.walked(text, at).unwrap_or_else(|| self.run(Search::Anchored, text, self.halved(text).as_ref(), at))
    }

    fn may_match(&self, text: Text, at: usize) -> bool {
        !self.plan.never && self.plan.may_begin(text.as_str().as_bytes(), at)
    }

    fn walk_for(&self, text: Text) -> Option<&Walk> {
        self.plan.walk.as_ref().filter(|walk| walk.reads(text.is_ascii()))
    }

    /// What the module's own matcher says of `at`; None when `regress` has to be asked.
    #[inline]
    fn walked<'t>(&self, text: Text<'t>, at: usize) -> Option<Option<Match<'t>>> {
        match self.walk_for(text)?.from(text.as_str().as_bytes(), at) {
            Walked::Match(end, spans) => {
                let groups = if self.groups == 0 { Groups::None(0) } else { Groups::Few(self.groups, spans) };
                Some(Some(Match { text: text.as_str(), range: at..end, groups }))
            }
            Walked::No => Some(None),
            Walked::Open => None,
        }
    }

    /// The match that begins at `at` of a text without halves.
    #[inline]
    fn try_at<'t>(&self, text: Text<'t>, at: usize) -> Option<Match<'t>> {
        self.walked(text, at).unwrap_or_else(|| self.run(Search::Anchored, text, None, at))
    }

    /// The match that `regress` finds, at `from` alone or there and later.
    fn run<'t>(&self, search: Search, text: Text<'t>, halves: Option<&Halved>, from: usize) -> Option<Match<'t>> {
        let kept = if matches!(search, Search::Anchored) { &self.anchored } else { &self.searched };
        let regex = kept.get_or_init(|| self.compile(search).expect("the pattern compiled before"));
        let source = text.as_str();
        let Some(halved) = halves else {
            let found = if text.is_ascii() { regex.find_from_ascii(source, from).next() } else { regex.find_from(source, from).next() };
            return found.map(|m| Match { text: source, range: m.range, groups: Groups::of(&m.captures) });
        };
        let found = regex.find_from(&halved.text, halved.place(from)).next()?;
        let captures: Vec<_> = found.captures.into_iter().map(|own| own.map(|range| halved.range(range))).collect();
        Some(Match { text: source, range: halved.range(found.range), groups: Groups::of(&captures) })
    }

    /// `search` for a pattern that matches a few texts or single characters.
    fn whole<'t>(&self, whole: &Whole, text: Text<'t>, mut from: usize) -> Option<Match<'t>> {
        let bytes = text.as_str().as_bytes();
        let (set, first) = self.plan.first.as_ref()?;
        loop {
            let at = match &self.plan.needles {
                Some(needles) if self.plan.needles_at == Some(0) => needles.find(bytes, from)?,
                _ => first.find(bytes, from)?,
            };
            let end = match whole {
                Whole::One if bytes[at] < 128 => Some(at + 1),
                Whole::One if set.all_other => Some(text.step(at)),
                // Not every character outside ASCII is one of the set.
                Whole::One => self.try_at(text, at).map(|found| found.end()),
                Whole::Texts(texts) => {
                    let stands = |own: &&String| {
                        bytes
                            .get(at..at + own.len())
                            .is_some_and(|t| if self.plan.any_case { t.eq_ignore_ascii_case(own.as_bytes()) } else { t == own.as_bytes() })
                    };
                    texts.iter().find(stands).map(|own| at + own.len())
                }
            };
            if let Some(end) = end {
                return Some(Match { text: text.as_str(), range: at..end, groups: Groups::None(self.groups) });
            }
            from = text.step(at);
        }
    }

    /// `search` in a text with halves. A match may begin inside a character, where the plan does not look.
    fn search_halves<'t>(&self, text: Text<'t>, halves: Option<&Halved>, from: usize) -> Option<Match<'t>> {
        if from == 0 && self.plan.opening.is_some() {
            if let Some(found) = self.run(Search::Anchored, text, halves, 0) {
                return Some(found);
            }
        }
        let needed = self.plan.needles.as_ref().is_none_or(|needles| needles.find(text.as_str().as_bytes(), from).is_some());
        needed.then(|| self.run(self.start_search(), text, halves, from)).flatten()
    }

    /// The first match at or after `from`, whatever the `y` flag says.
    pub(crate) fn search<'t>(&self, text: Text<'t>, halves: Option<&Halved>, from: usize) -> Option<Match<'t>> {
        let from = text.boundary(from)?;
        let (plan, bytes) = (&self.plan, text.as_str().as_bytes());
        if plan.never || bytes.len() - from < plan.least {
            return None;
        }
        if halves.is_some() {
            return self.search_halves(text, halves, from);
        }
        if plan.start == Start::Text {
            let short = bytes.len() <= SHORT;
            if from > 0 || !plan.may_begin(bytes, 0) || (short && plan.needles.as_ref().is_some_and(|n| n.find(bytes, 0).is_none())) {
                return None;
            }
            return self.try_at(text, 0);
        }
        let mut from = from;
        if from == 0 && plan.opening.is_some() {
            if let Some(found) = plan.may_begin(bytes, 0).then(|| self.try_at(text, 0)).flatten() {
                return Some(found);
            }
            from = text.step(0);
            if from > bytes.len() {
                return None;
            }
        }
        if let Some(whole) = &plan.whole {
            return self.whole(whole, text, from);
        }
        let distance = plan.needles_at.filter(|&at| at == 0 || text.is_ascii());
        if let (Some(needles), Some(distance)) = (&plan.needles, distance) {
            // The needles tell the place: each is the only one a match can begin at for it.
            let mut from = from + distance;
            loop {
                let at = needles.find(bytes, from)? - distance;
                if plan.may_begin(bytes, at) {
                    if let Some(found) = self.try_at(text, at) {
                        return Some(found);
                    }
                }
                from = at + distance + 1;
            }
        }
        // The place of the next needle: no match begins after the last.
        let mut needle = from;
        if let Some(needles) = &plan.needles {
            needle = needles.find(bytes, from)?;
        }
        if !plan.tries_places() && self.walk_for(text).is_none() {
            if let Some((_, first)) = &plan.first {
                from = first.find(bytes, from)?;
            }
            return self.run(self.start_search(), text, None, from);
        }
        // The next text a match can begin close to.
        let mut near = None;
        loop {
            if let (Some((texts, after)), true) = (&plan.near, near.is_none_or(|at| at < from)) {
                let at = texts.find(bytes, from)?;
                near = Some(at);
                from = (from..at).rev().find(|&i| !after.holds(bytes[i])).map_or(from, |i| i + 1);
            }
            from = match (plan.start, &plan.first) {
                (Start::Line, _) => line_start(text, from)?,
                (_, Some((_, first))) => first.find(bytes, from)?,
                _ => from,
            };
            if near.is_some_and(|at| at < from) {
                continue;
            }
            if let Some(needles) = plan.needles.as_ref().filter(|_| needle < from) {
                needle = needles.find(bytes, from)?;
            }
            if plan.may_begin(bytes, from) {
                if let Some(found) = self.try_at(text, from) {
                    return Some(found);
                }
            }
            from = text.step(from);
            if from > bytes.len() {
                return None;
            }
        }
    }
}

/// The first place at or after `from` where `^` holds with the `m` flag: the start, and after each line terminator.
fn line_start(text: Text, from: usize) -> Option<usize> {
    let (source, bytes) = (text.as_str(), text.as_str().as_bytes());
    if starts_line(bytes, from) {
        return Some(from);
    }
    if text.is_ascii() {
        return Some(from + bytes[from..].iter().position(|&b| b == b'\n' || b == b'\r')? + 1);
    }
    let rest = &source[from..];
    let (at, end) = rest.char_indices().find(|(_, c)| matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}'))?;
    Some(from + at + end.len_utf8())
}

/// How `regress` finds the places to try.
enum Search {
    /// As it chooses itself.
    Own,
    /// At the characters of a set. `regress` finds no such set for a pattern that begins with `\b` or an optional part,
    /// and then tries every place.
    First(Set),
    /// At the start position and nowhere else.
    Anchored,
}

/// The pattern read, or why it is not. What this module does not read it does not run either: the forms `regress` runs
/// otherwise than JavaScript could be in it.
fn tree_of(source: &str, flags: &str) -> Result<Tree, Error> {
    let known = |(at, flag): (usize, char)| "dgimsuvy".contains(flag) && !flags[..at].contains(flag);
    if !flags.char_indices().all(known) || (flags.contains('u') && flags.contains('v')) {
        return Err(Error(format!("`{flags}` are not the flags of a pattern")));
    }
    read(source, flags).ok_or_else(|| match regress::Regex::with_flags(source, flags) {
        Err(wrong) => Error(wrong.to_string()),
        Ok(_) => Error(
            "a repeated `\\b` is wrong; the `v` flag, `\\c`, an octal escape, an escaped letter or number that means nothing (`\\a`, `\\x4`, `\\p` \
             without `u`), a flag inside the pattern, a range with a class in it, a character past U+FFFF that is repeated \
             without `u` and a group that asks for its own text are not read: write it otherwise"
                .into(),
        ),
    })
}

/// What `regress` is given for a pattern.
fn given(source: &str, flags: &str, tree: &Tree) -> Result<(Box<str>, Box<str>), Error> {
    let source = without_counts(source, &tree.items, &tree.wide)
        .ok_or_else(|| Error("a repetition inside another one has a choice in it and is counted, or can be empty: write it otherwise".into()))?;
    let source = if tree.counts {
        halved(&source).ok_or_else(|| Error("half a surrogate pair is not read where a repetition is counted: write it otherwise".into()))?
    } else {
        source
    };
    if !flags.contains('i') || flags.contains(['u', 'v']) {
        return Ok((source.into(), flags.into()));
    }
    let folded = without_case(&source, tree.groups).ok_or_else(|| Error("half a surrogate pair is not read with the `i` flag: write it otherwise".into()))?;
    Ok((folded.into(), flags.replace('i', "").into()))
}

/// A class with the characters of `first`.
fn class_of(first: Set) -> String {
    let mut class = String::from("[");
    for byte in 0..128u8 {
        if first.holds(byte) {
            class.push_str(&format!("\\x{byte:02x}"));
        }
    }
    if first.other {
        class.push_str("\\u{80}-\\u{10ffff}");
    }
    class.push(']');
    class
}
