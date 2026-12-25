//! What a pattern says about its matches before it is run: the characters a match can begin with and those that can
//! stand before it, a few texts one of which every match holds, the least length, and whether a match begins where `^`
//! holds. `pattern.rs` uses them to skip the places and the texts where no match can be. A fact that is absent decides
//! nothing.

use crate::tree::{Item, Sequence, Set};

/// Texts one of which is in every match.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Texts {
    /// In small letters when the pattern ignores case.
    pub texts: Vec<String>,
    /// How far from the start of the match they stand, in characters, when that is always the same.
    pub at: Option<usize>,
    /// The characters a match can have before them.
    pub after: Set,
}

impl Texts {
    fn shortest(&self) -> usize {
        self.texts.iter().map(String::len).min().unwrap_or(0)
    }

    /// How much a search for these texts leaves out: long texts are rare, and few are found faster than many. One
    /// character at the start says no more than the characters a match begins with.
    fn worth(&self) -> usize {
        let shortest = self.shortest();
        if shortest == 1 && self.at == Some(0) {
            return 0;
        }
        (shortest.min(6) * 8 + usize::from(self.at.is_some()) * 2).saturating_sub(self.texts.len())
    }

    /// The same with the places a match can begin at: few when few characters can stand between.
    fn worth_near(&self) -> usize {
        self.worth() + (u128::BITS - self.after.ascii.count_ones()) as usize / 4
    }

    /// These texts after a part that takes some of `taken`, always `by` characters when that is known.
    fn moved(self, by: Option<usize>, taken: Set) -> Texts {
        Texts { at: self.at.zip(by).map(|(at, by)| at + by), after: self.after.or(taken), ..self }
    }
}

/// The texts of a pattern: those that are rarest, and those that tell best where a match begins.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct Both {
    rare: Option<Texts>,
    near: Option<Texts>,
}

impl Both {
    fn add(&mut self, with: Both) {
        let better = |a: Option<Texts>, b: Option<Texts>, worth: fn(&Texts) -> usize| match (a, b) {
            (Some(a), Some(b)) => Some(if worth(&b) > worth(&a) { b } else { a }),
            (a, b) => a.or(b),
        };
        self.rare = better(self.rare.take(), with.rare, Texts::worth);
        self.near = better(self.near.take(), with.near, Texts::worth_near);
    }

    fn of(texts: Option<Texts>) -> Both {
        Both { rare: texts.clone(), near: texts }
    }

    /// The texts of either of two ways.
    fn either(self, with: Both) -> Both {
        let both = |a: Option<Texts>, b: Option<Texts>| {
            let (a, b) = (a?, b?);
            let texts = Texts { at: a.at.filter(|_| a.at == b.at), after: a.after.or(b.after), texts: [a.texts, b.texts].concat() };
            (texts.texts.len() <= MOST_TEXTS).then_some(texts)
        };
        Both { rare: both(self.rare, with.rare), near: both(self.near, with.near) }
    }

    fn moved(self, by: Option<usize>, taken: Set) -> Both {
        Both { rare: self.rare.map(|t| t.moved(by, taken)), near: self.near.map(|t| t.moved(by, taken)) }
    }
}

/// More texts than this are not searched for together.
const MOST_TEXTS: usize = 32;

/// A character of a larger set is no text.
const MOST_CHARACTERS: u32 = 4;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Facts {
    /// The characters a match can begin with; absent when a match can be empty.
    pub first: Option<Set>,
    /// The second characters of a match; absent when it can have one character only.
    pub second: Option<Set>,
    /// The characters that can stand before a match; the start of the text always can.
    pub before: Option<Set>,
    /// The rarest texts one of which every match holds.
    pub texts: Option<Texts>,
    /// Texts one of which every match holds, close to its start.
    pub near: Option<Texts>,
    /// No match has fewer characters.
    pub least: usize,
    /// Every match begins where `^` holds.
    pub at_start: bool,
    /// The pattern matches nowhere: `(?!)`.
    pub never: bool,
    /// All the matches there are, when they are few or a single character, whatever stands around them.
    pub whole: Option<Whole>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Whole {
    /// Each character of `first`.
    One,
    /// These texts, the first of them where more than one stands.
    Texts(Vec<String>),
}

pub fn facts(items: &[Item], any_case: bool) -> Facts {
    let part = Reading { any_case }.sequence(items);
    let texts = part.texts();
    let mut before = part.before;
    let word = Set::word();
    if part.at_word && !part.empty && !part.first.other && part.first.ascii & !word.ascii == 0 {
        before.ascii &= !word.ascii;
    }
    let whole = match (items, &part.exact) {
        _ if !part.bare || part.least == 0 => None,
        ([Item::One { .. }], _) => Some(Whole::One),
        (_, Some(texts)) => Some(Whole::Texts(texts.clone())),
        _ => None,
    };
    Facts {
        first: (!part.empty && part.first != Set::ALL).then_some(part.first),
        second: (!part.empty && !part.single && part.second != Set::ALL).then_some(part.second),
        before: (before != Set::ALL).then_some(before),
        texts: texts.rare.filter(|t| t.worth() > 0),
        near: texts.near.filter(|t| t.worth() > 0 && t.after.ascii.count_ones() <= WIDEST),
        least: part.least,
        at_start: part.at_start,
        never: part.never,
        whole,
    }
}

/// With more characters than this between the start of a match and a text, the text tells little of the start.
const WIDEST: u32 = 90;

/// The parts without the ways that begin with `^`: what can match elsewhere than at the start of the text, for a
/// pattern without the `m` flag. None when nothing can.
pub fn after_start(items: &[Item]) -> Option<Sequence> {
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        match item {
            Item::Start => return None,
            Item::Arms(arms) => {
                let arms: Vec<Sequence> = arms.iter().filter_map(|arm| after_start(arm)).collect();
                if arms.is_empty() {
                    return None;
                }
                out.push(Item::Arms(arms));
            }
            Item::Loop { least, body, .. } if after_start(body).is_none() => {
                if *least > 0 {
                    return None;
                }
            }
            _ => out.push(item.clone()),
        }
    }
    Some(out)
}

/// What one part of a pattern says.
#[derive(Clone, Debug)]
struct Part {
    first: Set,
    /// The second characters of what it matches, when that has two or more.
    second: Set,
    /// It can match one character alone.
    single: bool,
    /// All the characters it can take.
    all: Set,
    /// ASCII characters the part is sure to match as a whole text: fewer than there are is right, more is wrong.
    lone: u128,
    /// The part can match without taking a character.
    empty: bool,
    /// The part never takes a character.
    zero: bool,
    least: usize,
    /// The part always takes `least` characters.
    fixed: bool,
    /// The texts the part matches, when they are few, in the order in which they are tried.
    exact: Option<Vec<String>>,
    /// Texts within the part, when it is not exact.
    within: Both,
    at_start: bool,
    /// The characters that can stand before the part.
    before: Set,
    /// The part begins with `\b`.
    at_word: bool,
    never: bool,
    /// Nothing in the part asks what stands around it, and it has no groups.
    bare: bool,
}

/// A part that takes no character and says nothing.
fn nothing() -> Part {
    Part {
        first: Set::NONE,
        second: Set::NONE,
        single: false,
        all: Set::NONE,
        lone: 0,
        empty: true,
        zero: true,
        least: 0,
        fixed: true,
        exact: None,
        within: Both::default(),
        at_start: false,
        before: Set::ALL,
        at_word: false,
        never: false,
        bare: false,
    }
}

/// The texts of a part that matches these and nothing else.
fn own(exact: &Option<Vec<String>>) -> Both {
    let texts = exact.clone().filter(|texts| !texts.is_empty() && texts.iter().all(|t| !t.is_empty()));
    Both::of(texts.map(|texts| Texts { texts, at: Some(0), after: Set::NONE }))
}

impl Part {
    fn texts(&self) -> Both {
        let mut texts = own(&self.exact);
        texts.add(self.within.clone());
        texts
    }

    fn or(self, with: Part) -> Part {
        let within = self.texts().either(with.texts());
        let exact = self.exact.zip(with.exact).map(|(mut a, b)| {
            b.into_iter().for_each(|text| {
                if !a.contains(&text) {
                    a.push(text)
                }
            });
            a
        });
        Part {
            first: self.first.or(with.first),
            second: self.second.or(with.second),
            single: self.single || with.single,
            all: self.all.or(with.all),
            lone: self.lone | with.lone,
            empty: self.empty || with.empty,
            zero: self.zero && with.zero,
            fixed: self.fixed && with.fixed && self.least == with.least,
            least: self.least.min(with.least),
            exact: exact.filter(|exact| exact.len() <= MOST_TEXTS),
            within,
            at_start: self.at_start && with.at_start,
            before: self.before.or(with.before),
            at_word: self.at_word && with.at_word,
            never: self.never && with.never,
            bare: self.bare && with.bare,
        }
    }
}

/// The texts that stand side by side in a sequence.
struct Run {
    texts: Vec<String>,
    /// Where they stand, and what can be taken before them.
    at: Option<usize>,
    after: Set,
}

impl Run {
    fn new() -> Run {
        Run { texts: vec![String::new()], at: Some(0), after: Set::NONE }
    }

    fn done(&mut self) -> Both {
        let texts = std::mem::replace(self, Run::new());
        own(&Some(texts.texts)).moved(texts.at, texts.after)
    }

    fn is_new(&self) -> bool {
        self.texts.iter().all(String::is_empty)
    }
}

struct Reading {
    any_case: bool,
}

impl Reading {
    fn arms(&self, arms: &[Sequence]) -> Part {
        arms.iter().map(|arm| self.sequence(arm)).reduce(Part::or).unwrap_or_else(nothing)
    }

    fn sequence(&self, items: &[Item]) -> Part {
        let mut whole = Part { exact: Some(Vec::new()), bare: true, ..nothing() };
        let mut run = Run::new();
        let mut parts = 0;
        for item in items {
            if matches!(item, Item::Open(_) | Item::Close(_)) {
                whole.bare = false;
                continue;
            }
            let part = self.of_item(item);
            parts += 1;
            if whole.zero {
                whole.at_start |= part.at_start;
                whole.at_word |= part.at_word;
                whole.before = whole.before.and(part.before);
            }
            if whole.single {
                whole.second = whole.second.or(part.first);
            }
            if whole.empty {
                whole.first = whole.first.or(part.first);
                whole.second = whole.second.or(part.second);
            }
            whole.single = (whole.single && part.empty) || (whole.empty && part.single);
            whole.empty &= part.empty;
            whole.never |= part.never;
            whole.bare &= part.bare;
            whole.lone = if parts == 1 { part.lone } else { 0 };
            let at = whole.fixed.then_some(whole.least);
            let taken = whole.all;
            whole.zero &= part.zero;
            whole.fixed &= part.fixed;
            whole.least = whole.least.saturating_add(part.least);
            whole.all = whole.all.or(part.all);
            match &part.exact {
                Some(texts) => {
                    if run.texts.len() * texts.len() > MOST_TEXTS {
                        whole.exact = None;
                        whole.within.add(run.done());
                    }
                    if run.is_new() {
                        run = Run { texts: run.texts, at, after: taken };
                    }
                    run.texts = run.texts.iter().flat_map(|before| texts.iter().map(move |text| format!("{before}{text}"))).collect();
                }
                None => {
                    whole.exact = None;
                    // What takes no character does not part the texts around it.
                    if !part.zero {
                        whole.within.add(run.done());
                        whole.within.add(part.within.moved(at, taken));
                    }
                }
            }
        }
        if whole.exact.is_some() {
            whole.exact = Some(run.texts);
        } else {
            whole.within.add(run.done());
        }
        whole
    }

    /// The characters of a small set, each a text.
    fn texts_of(&self, set: Set, known: bool, text: Option<char>) -> Option<Vec<String>> {
        if let Some(text) = text {
            return Some(vec![text.to_string()]);
        }
        let small = |c: char| if self.any_case { c.to_ascii_lowercase() } else { c };
        let mut texts: Vec<char> =
            (0..128u8).filter(|&b| known && !set.other && set.ascii.count_ones() <= MOST_CHARACTERS && set.holds(b)).map(|b| small(b.into())).collect();
        texts.sort_unstable();
        texts.dedup();
        (!texts.is_empty()).then(|| texts.into_iter().map(String::from).collect())
    }

    fn of_item(&self, item: &Item) -> Part {
        match item {
            &Item::One { set, known, text } => Part {
                first: set,
                single: true,
                all: set,
                lone: if known { set.ascii } else { 0 },
                empty: false,
                zero: false,
                least: 1,
                exact: self.texts_of(set, known, text),
                bare: known,
                ..nothing()
            },
            Item::Start => Part { at_start: true, ..nothing() },
            Item::Word(at) => Part { at_word: *at, ..nothing() },
            Item::Open(_) | Item::Close(_) | Item::End => nothing(),
            Item::Arms(own) => self.arms(own),
            Item::Look { ahead, not, arms } => {
                let inner = self.arms(arms);
                match (ahead, not) {
                    // Not even nothing may follow: `(?!)`.
                    (true, true) => Part { never: inner.exact.is_some_and(|texts| texts.iter().any(String::is_empty)), ..nothing() },
                    (false, true) => Part { before: Set { ascii: inner.lone, ..Set::NONE }.inverted(), ..nothing() },
                    _ => nothing(),
                }
            }
            Item::Loop { least, most, greedy, body, .. } => {
                let once = self.sequence(body);
                let again = if *most > 1 && (once.single || once.empty) { once.first } else { Set::NONE };
                let round = Part {
                    second: once.second.or(again),
                    exact: None,
                    within: Both::default(),
                    lone: 0,
                    at_start: false,
                    at_word: false,
                    before: Set::ALL,
                    never: false,
                    ..once.clone()
                };
                match least {
                    0 => {
                        let exact = once.exact.filter(|exact| *most == 1 && exact.len() < MOST_TEXTS);
                        let exact = exact.map(|mut exact| {
                            // A round that takes nothing is no round: the arms after it are tried before it is left out.
                            exact.retain(|text| !text.is_empty());
                            exact.insert(if *greedy { exact.len() } else { 0 }, String::new());
                            exact
                        });
                        Part { empty: true, least: 0, fixed: once.zero, exact, ..round }
                    }
                    1 if *most == 1 => once,
                    _ => Part {
                        least: once.least.saturating_mul(*least),
                        fixed: once.fixed && least == most,
                        within: once.texts(),
                        at_start: once.at_start,
                        at_word: once.at_word,
                        before: once.before,
                        never: once.never,
                        ..round
                    },
                }
            }
            // Anything, or nothing.
            Item::Back(_) => Part { first: Set::ALL, second: Set::ALL, single: true, all: Set::ALL, zero: false, fixed: false, ..nothing() },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::read;

    fn items(source: &str) -> Sequence {
        read(source, "").expect("a pattern it reads").items
    }

    fn of(source: &str) -> Facts {
        facts(&items(source), false)
    }

    fn set(characters: &str) -> Set {
        characters.chars().map(Set::of).fold(Set::NONE, Set::or)
    }

    #[test]
    fn tells_the_characters_at_the_start_and_before_it() {
        let car = of(r"(?<![.x])(?:car|bus)?;");
        assert_eq!((car.first, car.second, car.least), (Some(set("cb;")), None, 1));
        assert_eq!(car.before, Some(set(".x").inverted()));
        assert_eq!(of(r"\bgoal").before, Some(Set { ascii: !Set::word().ascii, ..Set::ALL }));
        assert_eq!(of("(?:car|bus){2}").second, Some(set("au")));
        // It can be empty, and it can take anything.
        assert_eq!((of("a*").first, of(r"[\s\S]b").first), (None, None));
        assert!(of("a(?!)").never && of("(?:^a|^b)c").at_start && !of("(?:^a|b)c").at_start);
    }

    #[test]
    fn tells_the_texts_every_match_holds() {
        let rarest = |source: &str| of(source).texts.map(|t| (t.texts, t.at));
        assert_eq!(rarest(r"\s*(?:own|goal)\("), Some((vec!["own(".into(), "goal(".into()], None)));
        assert_eq!(rarest(r"\w[xy]car"), Some((vec!["xcar".into(), "ycar".into()], Some(1))));
        assert_eq!(rarest(r"car|\w+"), None);
        let near = of(r"\w+\.goal[^;]*;\s*referee").near.unwrap();
        assert_eq!((near.texts, near.after), (vec![".goal".to_string()], Set::word()));
    }

    #[test]
    fn tells_all_the_matches_when_they_are_few() {
        assert_eq!(of("[;,]").whole, Some(Whole::One));
        assert_eq!(of("ca?r|bus").whole, Some(Whole::Texts(vec!["car".into(), "cr".into(), "bus".into()])));
        assert_eq!(of("(?:own )??goal").whole, Some(Whole::Texts(vec!["goal".into(), "own goal".into()])));
        for source in ["(car)", r"\bcar", "car(?=s)", "ca*r", "a?"] {
            assert_eq!(of(source).whole, None, "{source}");
        }
    }

    #[test]
    fn leaves_out_the_ways_that_begin_at_the_start() {
        let later = after_start(&items("(?:^|,)goal")).unwrap();
        assert_eq!(facts(&later, false).whole, Some(Whole::Texts(vec![",goal".into()])));
        assert_eq!(after_start(&items("^goal|^own")), None);
    }
}
