//! A matcher of its own. It walks a pattern taking the first way at every choice: a repetition goes on as long as it
//! can, and of the alternatives the first that matches is taken. That is the order in which JavaScript tries them, so a
//! walk that arrives has JavaScript's match. A walk that fails has failed for good when no choice on its way could have
//! gone otherwise; most choices are of that kind, the next character decides. After any other choice in a group or a
//! repetition the answer is `Walked::Open`, and `regress` is asked for this place. One that stands in no other part goes
//! through its ways itself (`Greedy`, `Fork`), and one that takes as little as it can (`Lazy`) goes through them until the
//! part around it is at its end. Nothing here allocates.
//!
//! `Reading` finds out for each choice what decides it. It keeps what the rest of the pattern can go on with (`Rest`): a
//! choice could go otherwise only where the other way and the rest can both begin.

use crate::tree::{Item, Sequence, Set, Tree};
use std::ops::Range;

/// Patterns with more groups are not walked.
pub const MOST_GROUPS: usize = 12;

/// Nor is a choice with more arms: each arm is compared with all after it.
const MOST_ARMS: usize = 500;

/// Where each group stands, group n at n - 1; `NOWHERE` for one that took no part.
pub type Spans = [(usize, usize); MOST_GROUPS];

pub const NOWHERE: (usize, usize) = (usize::MAX, usize::MAX);

#[derive(Debug)]
pub struct Walk {
    steps: Vec<Step>,
    any_case: bool,
    /// With `iu` two characters outside ASCII belong to `\w`.
    ascii_only: bool,
    /// `Tree::counts`: the walk ends at a character past U+FFFF, open.
    counts: bool,
}

/// The ASCII characters of a set by bit, in words that a module reads without a call.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Bits([u32; 4]);

impl Bits {
    fn of(set: u128) -> Bits {
        Bits([set as u32, (set >> 32) as u32, (set >> 64) as u32, (set >> 96) as u32])
    }

    /// `byte` is under 128.
    #[inline]
    fn holds(&self, byte: u8) -> bool {
        self.0[usize::from(byte >> 5 & 3)] >> (byte & 31) & 1 == 1
    }
}

/// The characters one place can go on with: more than there are is safe. The last bit stands for every character outside
/// ASCII too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct May(Bits);

const FAR: u128 = 1 << 127;

impl May {
    const NONE: May = May(Bits([0; 4]));

    fn of(set: u128) -> May {
        May(Bits::of(set))
    }

    #[inline]
    fn holds(&self, byte: u8) -> bool {
        self.0.holds(byte.min(127))
    }
}

/// Where a part can match: before a character of `set`, and at the `end` of the text or not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Begins {
    set: May,
    end: bool,
}

impl Begins {
    const NOWHERE: Begins = Begins { set: May::NONE, end: false };

    /// `next`: the character there, None at the end of the text.
    #[inline]
    fn before(&self, next: Option<&u8>) -> bool {
        next.map_or(self.end, |&b| self.set.holds(b))
    }
}

/// `set` for a `May`.
fn may(set: Set) -> u128 {
    if set.other {
        set.ascii | FAR
    } else {
        set.ascii
    }
}

/// The characters a part takes.
#[derive(Clone, Copy, Debug)]
struct Takes {
    ascii: Bits,
    far: Far,
}

/// Which characters outside ASCII are in a set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Far {
    None,
    /// The walk ends at one of them, open.
    Some,
    All,
}

impl Takes {
    fn of(set: Set) -> Takes {
        let far = match (set.other, set.all_other) {
            (_, true) => Far::All,
            (true, false) => Far::Some,
            (false, false) => Far::None,
        };
        Takes { ascii: Bits::of(set.ascii), far }
    }
}

#[derive(Debug)]
enum Step {
    /// One character of the set.
    One(Takes),
    Text(Box<[u8]>),
    /// As many characters of the set as there are. One of `others` that is not needed could begin what follows.
    Run {
        set: Takes,
        least: usize,
        most: usize,
        others: May,
    },
    /// As few characters of the set as let the steps after this one match, which can do so where `after` says. This step
    /// and the next two try the steps after them for each way they can go. `inner`: it stands in a part that others
    /// follow, and more characters may let those match too.
    Lazy {
        set: Takes,
        least: usize,
        most: usize,
        after: Begins,
        inner: bool,
    },
    /// As many characters of the set as let the steps after this one match. This one and `Fork` have no parts after the
    /// one they stand in.
    Greedy {
        set: Takes,
        least: usize,
        most: usize,
        after: Begins,
    },
    /// The first arm that lets the steps after this one match.
    Fork(Vec<Arm>),
    Open(usize),
    Close(usize),
    Start,
    LineStart,
    End,
    LineEnd,
    Word(bool),
    Ahead {
        not: bool,
        arms: Vec<Arm>,
    },
    Behind {
        not: bool,
        arms: Vec<Before>,
    },
    Arms(Vec<Arm>),
    /// The text of a group.
    Back(usize),
    /// A round that is not needed and begins with one of `others` could be left out.
    Loop {
        least: usize,
        most: usize,
        starts: May,
        others: May,
        body: Vec<Step>,
        groups: Range<usize>,
    },
    /// A loop whose rounds take one or two characters, as in `(?:[^"\\]|\\.)*`.
    Short {
        least: usize,
        most: usize,
        others: May,
        ways: Vec<Way>,
    },
}

#[derive(Debug)]
struct Arm {
    begins: Begins,
    /// The same of the arms after it that could match in its place.
    others: Begins,
    steps: Vec<Step>,
    groups: bool,
}

/// An arm of one or two characters.
#[derive(Debug)]
struct Way {
    first: Takes,
    second: Option<Takes>,
    /// `(?!\1)` stands before it.
    not_group: Option<usize>,
    others: May,
}

/// What a lookbehind asks of the characters before a place, the first one first.
#[derive(Debug)]
struct Before {
    at_start: bool,
    sets: Vec<Takes>,
}

fn is_word(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// The bytes of the character that begins with `byte`.
fn width(byte: u8) -> usize {
    match byte {
        0..=0x7f => 1,
        0x80..=0xdf => 2,
        0xe0..=0xef => 3,
        _ => 4,
    }
}

/// How a walk from a place ended.
pub enum Walked {
    /// A match, its end and its groups.
    Match(usize, Spans),
    No,
    /// It failed, and another way may not.
    Open,
}

impl Walk {
    /// None for a pattern this matcher does not know.
    pub fn new(tree: &Tree, flags: &str) -> Option<Walk> {
        if tree.groups > MOST_GROUPS {
            return None;
        }
        let any_case = flags.contains('i');
        let steps = Reading { lines: flags.contains('m'), any_case }.steps(&tree.items, Rest::NOTHING, true)?;
        Some(Walk { steps, any_case, ascii_only: any_case && flags.contains('u'), counts: tree.counts })
    }

    /// Whether texts with this property can be walked.
    #[inline]
    pub fn reads(&self, ascii: bool) -> bool {
        ascii || !self.ascii_only
    }

    /// Walks the pattern from `at`, where a character of the UTF-8 `text` begins.
    pub fn from(&self, text: &[u8], at: usize) -> Walked {
        let mut walker = Walker { text, any_case: self.any_case, counts: self.counts, found: [NOWHERE; MOST_GROUPS], open: false, stopped: false };
        match walker.walk(&self.steps, at, &mut [0; MOST_GROUPS]) {
            Some(end) => Walked::Match(end, walker.found),
            None if walker.stopped => Walked::Open,
            None => Walked::No,
        }
    }
}

struct Walker<'t> {
    text: &'t [u8],
    any_case: bool,
    counts: bool,
    found: Spans,
    /// A choice that could have gone otherwise was made in the parts being walked.
    open: bool,
    /// The parts failed after such a choice, or at a character this matcher knows too little of: the walk ends without
    /// an answer.
    stopped: bool,
}

/// Where the groups being walked begin.
type Opened = [usize; MOST_GROUPS];

impl Walker<'_> {
    #[inline]
    fn next_may(&self, set: &May, at: usize) -> bool {
        self.text.get(at).is_some_and(|&b| set.holds(b))
    }

    /// The place after the character at `at` when it is one of `set`.
    #[inline]
    fn take(&mut self, set: &Takes, at: usize) -> Option<usize> {
        let byte = *self.text.get(at)?;
        if byte < 128 {
            return set.ascii.holds(byte).then_some(at + 1);
        }
        self.stopped |= set.far == Far::Some || (byte >= 0xf0 && self.counts);
        (set.far == Far::All).then(|| at + width(byte))
    }

    /// The end of the text of a group that stands at `at` once more.
    #[inline]
    fn again(&mut self, group: usize, at: usize) -> Option<usize> {
        let (from, to) = self.found[group - 1];
        let own = if from == usize::MAX { &[][..] } else { &self.text[from..to] };
        let end = at + own.len();
        let here = self.text.get(at..end);
        if here == Some(own) {
            return Some(end);
        }
        // No character outside ASCII is another case of one within it, or the text is all ASCII.
        self.stopped |= self.any_case && !own.is_ascii();
        here.filter(|here| self.any_case && here.eq_ignore_ascii_case(own)).map(|_| end)
    }

    /// Walks parts whose failure leaves another way beside them, or around them: only a choice within them can leave
    /// the failure open.
    fn within(&mut self, steps: &[Step], at: usize) -> Option<usize> {
        let open = std::mem::take(&mut self.open);
        let end = self.walk(steps, at, &mut [0; MOST_GROUPS]);
        self.open |= open;
        end
    }

    /// The end of the match of `steps` from `at`; None when they fail, for good unless `stopped` is set.
    fn walk(&mut self, steps: &[Step], mut at: usize, opened: &mut Opened) -> Option<usize> {
        let text = self.text;
        for (i, step) in steps.iter().enumerate() {
            let next = match step {
                Step::One(set) => self.take(set, at),
                Step::Text(own) => text.get(at..at + own.len()).is_some_and(|t| *t == **own).then(|| at + own.len()),
                Step::Run { set, least, most, others } => self.run(set, *least, *most, others, at),
                Step::Lazy { set, least, most, after, inner } => {
                    let (open, found) = (self.open, self.found);
                    let mut times = 0;
                    loop {
                        if times >= *least && after.before(text.get(at)) {
                            self.open = false;
                            let end = self.walk(&steps[i + 1..], at, opened);
                            if end.is_some() || self.stopped {
                                self.open |= open || (*inner && times < *most);
                                return end;
                            }
                            self.found = found;
                        }
                        let next = if times < *most { self.take(set, at) } else { None };
                        let Some(next) = next.filter(|_| !self.stopped) else { break };
                        at = next;
                        times += 1;
                    }
                    self.open = open;
                    None
                }
                Step::Greedy { set, least, most, after } => {
                    let (open, found) = (self.open, self.found);
                    let shortest = at + least;
                    let mut longest = self.run(set, *least, *most, &May::NONE, at);
                    while let Some(at) = longest.filter(|_| !self.stopped) {
                        if after.before(text.get(at)) {
                            self.open = false;
                            let end = self.walk(&steps[i + 1..], at, opened);
                            if end.is_some() || self.stopped {
                                return end;
                            }
                            self.found = found;
                        }
                        longest = (shortest..at).rev().find(|&i| text[i] & 0xc0 != 0x80);
                    }
                    self.open = open;
                    None
                }
                Step::Fork(arms) => {
                    let (open, found) = (self.open, self.found);
                    let next = text.get(at);
                    for arm in arms.iter().filter(|arm| arm.begins.before(next)) {
                        self.open = false;
                        // After the arm `open` tells whether it could have gone otherwise, for a failure of the rest.
                        let end = self.walk(&arm.steps, at, opened).and_then(|end| self.walk(&steps[i + 1..], end, opened));
                        if end.is_some() || self.stopped {
                            return end;
                        }
                        self.found = found;
                    }
                    self.open = open;
                    None
                }
                Step::Open(group) => {
                    opened[group - 1] = at;
                    Some(at)
                }
                Step::Close(group) => {
                    self.found[group - 1] = (opened[group - 1], at);
                    Some(at)
                }
                Step::Start => (at == 0).then_some(at),
                Step::LineStart => starts_line(text, at).then_some(at),
                Step::End => (at == text.len()).then_some(at),
                Step::LineEnd => ends_line(text, at).then_some(at),
                Step::Word(wanted) => {
                    let before = at > 0 && is_word(text[at - 1]);
                    ((before != text.get(at).is_some_and(|&b| is_word(b))) == *wanted).then_some(at)
                }
                Step::Ahead { not, arms } => {
                    // What a lookahead has matched is settled: no other way in it is tried later.
                    let open = self.open;
                    let found = self.one_of(arms, at).is_some();
                    self.open = open;
                    (found != *not).then_some(at)
                }
                Step::Behind { not, arms } => (arms.iter().any(|arm| self.stands_before(arm, at)) != *not).then_some(at),
                Step::Arms(arms) => self.one_of(arms, at),
                Step::Back(group) => self.again(*group, at),
                Step::Loop { least, most, starts, others, body, groups } => {
                    let mut times = 0;
                    while times < *most && self.next_may(starts, at) {
                        // Each round begins without the groups of the last one.
                        let before = (!groups.is_empty()).then_some(self.found);
                        self.found[groups.clone()].fill(NOWHERE);
                        let Some(end) = self.within(body, at) else {
                            if let Some(before) = before {
                                self.found = before;
                            }
                            break;
                        };
                        self.open |= times >= *least && self.next_may(others, at);
                        at = end;
                        times += 1;
                    }
                    (times >= *least).then_some(at)
                }
                Step::Short { least, most, others, ways } => {
                    let mut times = 0;
                    while times < *most && !self.stopped {
                        let Some(end) = self.one_way(ways, at) else { break };
                        self.open |= times >= *least && self.next_may(others, at);
                        at = end;
                        times += 1;
                    }
                    (times >= *least).then_some(at)
                }
            };
            match next {
                Some(next) if !self.stopped => at = next,
                _ => {
                    self.stopped |= self.open;
                    return None;
                }
            }
        }
        Some(at)
    }

    #[inline]
    fn run(&mut self, set: &Takes, least: usize, most: usize, others: &May, from: usize) -> Option<usize> {
        let text = self.text;
        let end = text.len().min(from.saturating_add(most));
        let mut at = from;
        let (mut far, mut pair) = (false, false);
        while at < end {
            let byte = text[at];
            if byte < 128 {
                if !set.ascii.holds(byte) {
                    break;
                }
            } else {
                match set.far {
                    Far::None => break,
                    Far::All => {
                        far = true;
                        pair |= byte >= 0xf0;
                    }
                    // The answer is open already. Reading on would read a long run again from each place in it.
                    Far::Some => {
                        self.stopped = true;
                        break;
                    }
                }
            }
            at += 1;
        }
        // Here bytes are counted for characters.
        self.stopped |= far && (least > 1 || most < usize::MAX || (pair && self.counts));
        if *others != May::NONE && at - from > least {
            self.open |= text[from + least..at].iter().any(|&b| others.holds(b));
        }
        (at - from >= least).then_some(at)
    }

    /// The end of the first of `arms` that matches at `at`.
    fn one_of(&mut self, arms: &[Arm], at: usize) -> Option<usize> {
        let next = self.text.get(at);
        for arm in arms.iter().filter(|arm| arm.begins.before(next)) {
            let before = arm.groups.then_some(self.found);
            if let Some(end) = self.within(&arm.steps, at) {
                self.open |= arm.others.before(next);
                return Some(end);
            }
            if self.stopped {
                return None;
            }
            if let Some(before) = before {
                self.found = before;
            }
        }
        None
    }

    /// `one_of` for arms of one or two characters.
    #[inline]
    fn one_way(&mut self, ways: &[Way], at: usize) -> Option<usize> {
        let byte = *self.text.get(at)?;
        for way in ways {
            let Some(mut end) = self.take(&way.first, at) else { continue };
            if way.not_group.is_some_and(|group| self.again(group, at).is_some()) {
                continue;
            }
            if let Some(second) = &way.second {
                match self.take(second, end) {
                    Some(next) => end = next,
                    None => continue,
                }
            }
            self.open |= way.others.holds(byte);
            return Some(end);
        }
        None
    }

    fn stands_before(&mut self, arm: &Before, at: usize) -> bool {
        let Some(from) = at.checked_sub(arm.sets.len()) else { return false };
        let before = &self.text[from..at];
        if before.is_ascii() {
            return before.iter().zip(&arm.sets).all(|(&b, set)| set.ascii.holds(b)) && (!arm.at_start || from == 0);
        }
        match arm.sets[..] {
            // The last byte of a longer character tells as much as all of it.
            [Takes { far: Far::None, .. }] => false,
            [Takes { far: Far::All, .. }] if !arm.at_start => true,
            _ => {
                self.stopped = true;
                false
            }
        }
    }
}

/// Whether `^` with the `m` flag holds at `at`.
pub fn starts_line(text: &[u8], at: usize) -> bool {
    at == 0 || matches!(text[at - 1], b'\n' | b'\r') || (text[at - 1] >= 128 && FAR_LINE_ENDS.iter().any(|end| text[..at].ends_with(end)))
}

/// Whether `$` with the `m` flag holds at `at`.
fn ends_line(text: &[u8], at: usize) -> bool {
    text.get(at).is_none_or(|&b| matches!(b, b'\n' | b'\r') || (b >= 128 && FAR_LINE_ENDS.iter().any(|end| text[at..].starts_with(end))))
}

/// The line terminators outside ASCII, U+2028 and U+2029.
const FAR_LINE_ENDS: [&[u8]; 2] = ["\u{2028}".as_bytes(), "\u{2029}".as_bytes()];

/// What the parts after a place can go on with there: more than they can is safe, less is wrong.
#[derive(Clone, Copy)]
struct Rest {
    /// The next characters with which they can match when the character before is one of `\w`, and when it is not.
    after_word: u128,
    after_other: u128,
    /// They can match at the end of the text.
    end: bool,
    /// They match whatever comes.
    sure: bool,
}

impl Rest {
    /// The end of the pattern.
    const NOTHING: Rest = Rest { after_word: u128::MAX, after_other: u128::MAX, end: true, sure: true };

    fn one(set: u128) -> Rest {
        Rest { after_word: set, after_other: set, end: false, sure: false }
    }

    fn or(self, with: Rest) -> Rest {
        Rest {
            after_word: self.after_word | with.after_word,
            after_other: self.after_other | with.after_other,
            end: self.end || with.end,
            sure: self.sure || with.sure,
        }
    }

    fn any(self) -> u128 {
        self.after_word | self.after_other
    }

    fn begins(self) -> Begins {
        Begins { set: May::of(self.any()), end: self.end }
    }

    /// Whether no character lets both match after a character of `before` (None: any, or the start of the text).
    fn parts_from(self, with: Rest, before: Option<u128>) -> bool {
        let word = Set::word().ascii;
        let (word_before, other_before) = before.map_or((true, true), |set| (set & word != 0, set & !word != 0));
        !(word_before && self.after_word & with.after_word != 0) && !(other_before && self.after_other & with.after_other != 0)
    }
}

/// Whether the parts take a character in every match.
fn takes(items: &[Item]) -> bool {
    items.iter().any(|item| match item {
        Item::One { .. } => true,
        Item::Arms(arms) => arms.iter().all(|arm| takes(arm)),
        Item::Loop { least, body, .. } => *least > 0 && takes(body),
        _ => false,
    })
}

/// The characters the parts can end with; None when they may take none, or when it is not known.
fn last(items: &[Item]) -> Option<u128> {
    for item in items.iter().rev() {
        match item {
            Item::One { set, known: true, .. } => return Some(may(*set)),
            Item::Loop { least, body, .. } if *least > 0 => return last(body),
            Item::Arms(arms) => return arms.iter().map(|arm| last(arm)).try_fold(0, |all, set| Some(all | set?)),
            Item::One { .. } | Item::Loop { .. } | Item::Back(_) => return None,
            _ => {}
        }
    }
    None
}

fn groups_in(items: &[Item]) -> Option<Range<usize>> {
    let mut all: Option<Range<usize>> = None;
    let mut add = |range: Option<Range<usize>>| {
        if let Some(range) = range {
            all = Some(all.take().map_or(range.clone(), |a| a.start.min(range.start)..a.end.max(range.end)));
        }
    };
    for item in items {
        match item {
            Item::Open(group) => add(Some(group - 1..*group)),
            Item::Loop { body, .. } => add(groups_in(body)),
            Item::Arms(arms) | Item::Look { arms, .. } => arms.iter().for_each(|arm| add(groups_in(arm))),
            _ => {}
        }
    }
    all
}

/// The parts without the marks of the groups.
fn unmarked(items: &[Item]) -> impl Iterator<Item = (usize, &Item)> {
    items.iter().enumerate().filter(|(_, item)| !matches!(item, Item::Open(_) | Item::Close(_)))
}

fn same(a: &Item, b: &Item) -> bool {
    let same_items = |a: &[Item], b: &[Item]| {
        let (mut a, mut b) = (unmarked(a), unmarked(b));
        loop {
            match (a.next(), b.next()) {
                (None, None) => return true,
                (Some((_, a)), Some((_, b))) if same(a, b) => {}
                _ => return false,
            }
        }
    };
    match (a, b) {
        (Item::One { set: a, known: true, .. }, Item::One { set: b, known: true, .. }) => a == b && a.other == a.all_other,
        (Item::Loop { least, most, body, .. }, Item::Loop { least: b_least, most: b_most, body: b_body, .. }) => {
            least == b_least && most == b_most && same_items(body, b_body)
        }
        (Item::Word(a), Item::Word(b)) => a == b,
        _ => false,
    }
}

/// Whether both are one text each and neither begins with the other.
fn distinct_texts(a: &[Item], b: &[Item]) -> bool {
    let text = |item: &Item| match item {
        Item::One { text, known: true, .. } => *text,
        _ => None,
    };
    a.iter().chain(b).all(|item| text(item).is_some()) && a.iter().zip(b).any(|(a, b)| text(a) != text(b))
}

/// `steps` with the texts that stand side by side made one.
fn joined(steps: Vec<Step>) -> Vec<Step> {
    let mut out: Vec<Step> = Vec::with_capacity(steps.len());
    for step in steps {
        match (out.last_mut(), step) {
            (Some(Step::Text(before)), Step::Text(text)) => *before = [&before[..], &text[..]].concat().into(),
            (_, step) => out.push(step),
        }
    }
    out
}

/// The arm as one or two characters, with `(?!\1)` before them or not.
fn way_of(arm: &[Item]) -> Option<Way> {
    let (not_group, takes) = match arm {
        [Item::Look { ahead: true, not: true, arms }, takes @ ..] => match &arms[..] {
            [own] => match own[..] {
                [Item::Back(group)] => (Some(group), takes),
                _ => return None,
            },
            _ => return None,
        },
        _ => (None, arm),
    };
    let (first, second) = match takes {
        [Item::One { set, known: true, .. }] => (set, None),
        [Item::One { set, known: true, .. }, Item::One { set: second, known: true, .. }] => (set, Some(second)),
        _ => return None,
    };
    Some(Way { first: Takes::of(*first), second: second.map(|set| Takes::of(*set)), not_group, others: May::NONE })
}

struct Reading {
    /// The `m` flag.
    lines: bool,
    /// The `i` flag.
    any_case: bool,
}

impl Reading {
    /// What `items` and then `rest` can go on with.
    fn before(&self, items: &[Item], rest: Rest) -> Rest {
        let (word, all) = (Set::word().ascii, u128::MAX);
        let narrowed = |rest: Rest, after_word: u128, after_other: u128| Rest {
            after_word: rest.after_word & after_word,
            after_other: rest.after_other & after_other,
            end: rest.end,
            sure: false,
        };
        items.iter().rev().fold(rest, |rest, item| match item {
            Item::One { set, .. } => Rest::one(may(*set)),
            Item::Open(_) | Item::Close(_) => rest,
            Item::Start => narrowed(rest, if self.lines { !word } else { 0 }, all),
            Item::End => {
                let line_ends = if self.lines { 1 << b'\n' | 1 << b'\r' | FAR } else { 0 };
                narrowed(rest, line_ends, line_ends)
            }
            Item::Word(true) => narrowed(rest, !word, word),
            Item::Word(false) => narrowed(rest, word, !word),
            Item::Arms(arms) => arms.iter().map(|arm| self.before(arm, rest)).reduce(Rest::or).unwrap_or(rest),
            Item::Look { ahead: true, not: false, arms } if arms.iter().all(|arm| takes(arm)) => {
                let ahead = arms.iter().map(|arm| self.before(arm, Rest::NOTHING)).reduce(Rest::or).unwrap_or(rest);
                Rest { end: false, ..narrowed(rest, ahead.after_word, ahead.after_other) }
            }
            Item::Look { ahead: true, not: true, arms } => {
                let lone = |arm: &Sequence| match arm[..] {
                    [Item::One { set, known: true, .. }] if set.all_other => set.ascii,
                    [Item::One { set, known: true, .. }] => set.ascii & !FAR,
                    _ => 0,
                };
                let refused = arms.iter().map(lone).fold(0, |all, set| all | set);
                narrowed(rest, !refused, !refused)
            }
            Item::Look { .. } => narrowed(rest, all, all),
            Item::Loop { least, body, .. } => {
                let round = self.before(body, Rest::NOTHING);
                match least {
                    0 => Rest { sure: rest.sure, ..round.or(rest) },
                    _ => round,
                }
            }
            Item::Back(_) => Rest { sure: false, ..Rest::NOTHING },
        })
    }

    /// Whether at most one of the two can match at a place, and `a`, which is tried first, is refused there before the
    /// parts after it when it is `b`. They may begin with the same parts, which then end at the same place for both; `a`
    /// must still take a character after them, or it would be left before the two part.
    fn only_one(&self, a: (&[Item], Rest), b: (&[Item], Rest), before: Option<u128>) -> bool {
        let (mut a_items, mut b_items) = (unmarked(a.0), unmarked(b.0));
        let mut before = before;
        let (mut a_at, mut b_at) = (0, 0);
        loop {
            let (a_rest, b_rest) = (self.before(&a.0[a_at..], a.1), self.before(&b.0[b_at..], b.1));
            if !takes(&a.0[a_at..]) {
                return false;
            }
            if !(a_rest.end && b_rest.end) && a_rest.parts_from(b_rest, before) {
                return true;
            }
            match (a_items.next(), b_items.next()) {
                (Some((i, x)), Some((j, y))) if same(x, y) => {
                    (a_at, b_at) = (i + 1, j + 1);
                    if let Item::Loop { body, .. } = x {
                        // It ends at the same place only when what follows it cannot begin within it.
                        let round = self.before(body, Rest::NOTHING);
                        let ends = |after: Rest| round.parts_from(after, None);
                        if body.len() != 1 || !ends(self.before(&a.0[a_at..], a.1)) || !ends(self.before(&b.0[b_at..], b.1)) {
                            return false;
                        }
                    }
                    before = last(&a.0[..a_at]);
                }
                _ => return false,
            }
        }
    }

    /// The arms of a choice, which `rest` follows; `whole` when no part does.
    fn arms(&self, arms: &[Sequence], rest: Rest, before: Option<u128>, whole: bool) -> Option<Vec<Arm>> {
        if arms.len() > MOST_ARMS {
            return None;
        }
        let ways: Vec<Rest> = arms.iter().map(|arm| self.before(arm, rest)).collect();
        let one = |(i, arm): (usize, &Sequence)| {
            let apart = |other: &Sequence| rest.sure || distinct_texts(arm, other) || self.only_one((arm, rest), (other, rest), before);
            let later = arms.iter().zip(&ways).skip(i + 1).filter(|(other, _)| !apart(other)).map(|(_, way)| *way);
            let others = later.reduce(Rest::or).map_or(Begins::NOWHERE, Rest::begins);
            let steps = self.steps(arm, rest, whole)?;
            Some(Arm { begins: ways[i].begins(), others, steps, groups: groups_in(arm).is_some() })
        };
        arms.iter().enumerate().map(one).collect()
    }

    /// The steps for `items`, which `outer` follows; `whole` when no part does: the whole pattern, an arm of a choice at
    /// its end, a lookahead. None for a part this matcher does not know.
    fn steps(&self, items: &[Item], outer: Rest, whole: bool) -> Option<Vec<Step>> {
        let mut steps = Vec::with_capacity(items.len());
        // What follows the part at hand, as this goes from the last part to the first.
        let mut rest = outer;
        for (at, item) in items.iter().enumerate().rev() {
            let before = last(&items[..at]);
            let step = match item {
                Item::One { known: false, .. } => return None,
                Item::Back(group) => Step::Back(*group),
                Item::One { text: Some(c), .. } if !self.any_case => Step::Text(c.to_string().as_bytes().into()),
                Item::One { set, .. } if set.ascii.count_ones() == 1 && !set.other => Step::Text([set.ascii.trailing_zeros() as u8].into()),
                Item::One { set, .. } => Step::One(Takes::of(*set)),
                Item::Open(group) => Step::Open(*group),
                Item::Close(group) => Step::Close(*group),
                Item::Start if self.lines => Step::LineStart,
                Item::Start => Step::Start,
                Item::End if self.lines => Step::LineEnd,
                Item::End => Step::End,
                Item::Word(at) => Step::Word(*at),
                Item::Look { ahead: true, not, arms } => Step::Ahead { not: *not, arms: self.arms(arms, Rest::NOTHING, None, true)? },
                Item::Look { not, arms, .. } => Step::Behind { not: *not, arms: arms.iter().map(|arm| self.behind(arm)).collect::<Option<_>>()? },
                Item::Arms(arms) => {
                    let is_last = unmarked(&items[at + 1..]).next().is_none();
                    let arms = self.arms(arms, rest, before, whole && is_last)?;
                    if whole && arms.iter().any(|arm| arm.others != Begins::NOWHERE) {
                        Step::Fork(arms)
                    } else {
                        Step::Arms(arms)
                    }
                }
                Item::Loop { least, most, greedy, body, .. } => {
                    if !takes(body) {
                        return None;
                    }
                    let round = self.before(body, Rest::NOTHING);
                    // What follows a round: the next one, or the rest.
                    let after = Rest { sure: rest.sure && *least <= 1, ..if *most > 1 { round.or(rest) } else { rest } };
                    // The rest would be tried after fewer rounds, so after a round or what stands before the loop.
                    let before_all = before;
                    let before = last(body).and_then(|set| if *least == 0 { Some(set | before?) } else { Some(set) });
                    let decided = least == most || (rest.sure && *greedy) || self.only_one((body, after), (&items[at + 1..], outer), before);
                    let others = May::of(if decided { 0 } else { round.any() & rest.any() });
                    let (least, most) = (*least, *most);
                    match &body[..] {
                        [Item::One { set, known: true, .. }] if !decided && (whole || !greedy) => {
                            let (set, after) = (Takes::of(*set), rest.begins());
                            if *greedy {
                                Step::Greedy { set, least, most, after }
                            } else {
                                Step::Lazy { set, least, most, after, inner: !whole }
                            }
                        }
                        _ if !decided && whole && most == 1 => {
                            let (once, none) = (body.clone(), Vec::new());
                            Step::Fork(self.arms(&if *greedy { [once, none] } else { [none, once] }, rest, before_all, false)?)
                        }
                        _ if !decided && !greedy => return None,
                        [Item::One { set, known: true, .. }] => Step::Run { set: Takes::of(*set), least, most, others },
                        [Item::Arms(arms)] if arms.iter().all(|arm| way_of(arm).is_some()) => {
                            let ways = self.arms(arms, after, None, false)?.into_iter().zip(arms);
                            let ways = ways.filter_map(|(own, arm)| Some(Way { others: own.others.set, ..way_of(arm)? })).collect();
                            Step::Short { least, most, others, ways }
                        }
                        _ => Step::Loop {
                            least,
                            most,
                            starts: May::of(round.any()),
                            others,
                            body: self.steps(body, after, false)?,
                            groups: groups_in(body).unwrap_or(0..0),
                        },
                    }
                }
            };
            steps.push(step);
            rest = self.before(std::slice::from_ref(item), rest);
        }
        steps.reverse();
        Some(joined(steps))
    }

    fn behind(&self, arm: &Sequence) -> Option<Before> {
        let mut before = Before { at_start: false, sets: Vec::new() };
        for (i, item) in arm.iter().enumerate() {
            match item {
                Item::Start if i == 0 && !self.lines => before.at_start = true,
                Item::One { set, known: true, .. } => before.sets.push(Takes::of(*set)),
                _ => return None,
            }
        }
        Some(before)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tree::read;

    /// The end of the match at the start of `text`; Err(true) for an answer left open.
    fn walked(source: &str, flags: &str, text: &str) -> Result<usize, bool> {
        let walk = Walk::new(&read(source, flags).expect("a pattern it reads"), flags).expect("a pattern it walks");
        match walk.from(text.as_bytes(), 0) {
            Walked::Match(end, _) => Ok(end),
            Walked::No => Err(false),
            Walked::Open => Err(true),
        }
    }

    #[test]
    fn a_failure_is_final_where_the_next_character_decides() {
        assert_eq!(walked(r"\s*(\w+)\s*=", "", "  goals = 3"), Ok(9));
        assert_eq!(walked(r"\s*(\w+)\s*=", "", "  goals per match = 3"), Err(false));
        assert_eq!(walked(r"(?:&\s*(?:mut\s+)?)+car", "", "& mut &bus"), Err(false));
        assert_eq!(walked(r#""(?:[^"\\]|\\.)*";"#, "", r#""the \"cup\"","#), Err(false));
    }

    #[test]
    fn a_choice_in_no_other_part_goes_through_its_ways() {
        assert_eq!(walked(r"(\w+?)(\d+)$", "", "player10"), Ok(8));
        assert_eq!(walked(r"([\w.]+)\.(\w+);", "", "league.match.referee"), Err(false));
        assert_eq!(walked(r"(?:car|carport)(\w)$", "", "carports"), Ok(8));
        assert_eq!(walked(r"(?:(\w+)\s+)?(\w+)$", "", "striker"), Ok(7));
    }

    #[test]
    fn as_few_as_will_do_is_final_when_no_part_follows() {
        assert_eq!(walked(r"/\*[\s\S]*?\*/|//.*", "", "/* own goal */ */"), Ok(14));
        assert_eq!(walked(r"(?:/\*[\s\S]*?\*/|//.*);", "", "/* own goal */;"), Ok(15));
        assert_eq!(walked(r"(?:/\*[\s\S]*?\*/|//.*);", "", "/* own goal */ */;"), Err(true));
        assert_eq!(walked(r"goal(?=\w*?s)s;", "", "goals."), Err(false));
    }

    #[test]
    fn the_text_of_a_group_is_compared_in_any_case() {
        assert_eq!(walked(r"(\w+|ş)-\1;", "i", "Goal-gOAL;"), Ok(10));
        assert_eq!(walked(r"(\w+|ş)-\1;", "", "Goal-gOAL;"), Err(false));
        assert_eq!(walked(r"(car|[^a])-\1;", "i", "ş-ş;"), Ok(6));
        assert_eq!(walked(r"(car|[^a])-\1;", "i", "ş-Ş;"), Err(true));
    }

    #[test]
    fn another_choice_leaves_a_failure_open() {
        assert_eq!(walked(r"(?:\w+\s*)+;", "", "own goal"), Err(true));
        assert_eq!(walked(r"(?:(?:car|bus),)+;", "", "car,bus,bay"), Err(false));
        assert_eq!(walked(r"(?:(?:car|carport)p?)+;", "", "carport"), Err(true));
    }

    #[test]
    fn a_character_outside_ascii_is_taken_whole_or_ends_the_walk() {
        assert_eq!(walked(r"'[^']*'", "", "'ş🏆'"), Ok(8));
        assert_eq!(walked(r"\w+", "", "ağ"), Ok(1));
        assert_eq!(walked(r"[ş]", "", "ş"), Err(true));
        assert!(Walk::new(&read("car", "iu").unwrap(), "iu").is_some_and(|walk| walk.reads(true) && !walk.reads(false)));
    }
}
