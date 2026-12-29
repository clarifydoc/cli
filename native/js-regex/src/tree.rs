//! A pattern read into its parts, for what this module works out about it. A form the reading does not know ends it
//! (None), and such a pattern is refused.

/// A set of characters: the ASCII ones by bit, and of the characters outside ASCII whether one is in it (`other`) and
/// whether all are (`all_other`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Set {
    pub ascii: u128,
    pub other: bool,
    pub all_other: bool,
    /// Whether one past U+FFFF may be in it, or half of one.
    pub pairs: bool,
}

impl Set {
    pub const ALL: Set = Set { ascii: u128::MAX, other: true, all_other: true, pairs: true };
    pub const NONE: Set = Set { ascii: 0, other: false, all_other: false, pairs: false };
    /// Characters outside ASCII, not all of them.
    pub const SOME_OTHER: Set = Set { ascii: 0, other: true, all_other: false, pairs: false };

    pub fn word() -> Set {
        Set::range('0', '9').or(Set::range('A', 'Z')).or(Set::range('a', 'z')).or(Set::of('_'))
    }

    pub fn of(c: char) -> Set {
        Set::range(c, c)
    }

    pub fn range(from: char, to: char) -> Set {
        let mut set = if to.is_ascii() { Set::NONE } else { Set { pairs: to >= '\u{d7ff}', ..Set::SOME_OTHER } };
        for c in from as u32..=(to as u32).min(127) {
            set.ascii |= 1 << c;
        }
        set
    }

    pub fn or(self, with: Set) -> Set {
        Set { ascii: self.ascii | with.ascii, other: self.other || with.other, all_other: self.all_other || with.all_other, pairs: self.pairs || with.pairs }
    }

    pub fn and(self, with: Set) -> Set {
        Set { ascii: self.ascii & with.ascii, other: self.other && with.other, all_other: self.all_other && with.all_other, pairs: self.pairs && with.pairs }
    }

    /// The characters outside the set. The set must be known, no character too many: a set that is wider than the
    /// pattern's would lose characters here.
    pub fn inverted(self) -> Set {
        Set { ascii: !self.ascii, other: !self.all_other, all_other: !self.other, pairs: true }
    }

    /// Both cases of the letters. With `u` a few characters outside ASCII fold to a letter (the Kelvin sign to `k`), so
    /// a set with a letter may hold one of them, and a set with one of them any letter.
    fn any_case(self, unicode: bool) -> Set {
        if unicode && self.other {
            return Set::ALL;
        }
        let (upper, lower) = (Set::range('A', 'Z').ascii, Set::range('a', 'z').ascii);
        let letters = self.ascii & (upper | lower);
        let ascii = self.ascii | (self.ascii & upper) << 32 | (self.ascii & lower) >> 32;
        Set { ascii, other: self.other || (unicode && letters != 0), ..self }
    }

    pub fn holds(self, byte: u8) -> bool {
        if byte < 128 {
            self.ascii >> byte & 1 == 1
        } else {
            self.other
        }
    }
}

/// One part of a pattern. A group that is not repeated has no part of its own: its parts stand in the sequence around
/// it, a capturing one's between `Open` and `Close`.
#[derive(Clone, Debug, PartialEq)]
pub enum Item {
    /// One character of `set`. `known`: `set` holds what the part takes and nothing else, otherwise it may hold more.
    /// `text`: the one character it takes, the small letter for both cases with `i`.
    One {
        set: Set,
        known: bool,
        text: Option<char>,
    },
    Open(usize),
    Close(usize),
    /// `^`
    Start,
    /// `$`
    End,
    /// `\b`, and `\B` with `false`.
    Word(bool),
    /// `(?=…)`, `(?!…)`, `(?<=…)` and `(?<!…)`
    Look {
        ahead: bool,
        not: bool,
        arms: Vec<Sequence>,
    },
    /// `a|b|c`
    Arms(Vec<Sequence>),
    Loop {
        least: usize,
        most: usize,
        greedy: bool,
        body: Sequence,
        place: Place,
    },
    /// `\1`: the text of the group, or none.
    Back(usize),
}

pub type Sequence = Vec<Item>;

/// Where a repetition stands in the pattern, in characters: its body from `from`, its `*` or `{2}` from `sign`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub from: usize,
    pub sign: usize,
    pub end: usize,
}

pub struct Tree {
    pub items: Sequence,
    /// How many capturing groups there are.
    pub groups: usize,
    /// The names of the groups, with their numbers.
    pub names: Vec<(String, usize)>,
    /// The choices with more than `MANY` arms.
    pub wide: Vec<Wide>,
    /// A repetition with a count takes characters past U+FFFF, and there is no `u`: each is two of its rounds.
    pub counts: bool,
}

/// Where a choice of very many arms stands, in characters: from its first arm to the end of its last, and the `|` after
/// every arm that is the `MANY`th of its hundred.
#[derive(Debug, PartialEq)]
pub struct Wide {
    pub from: usize,
    pub signs: Vec<usize>,
    pub end: usize,
}

pub const MANY: usize = 100;

/// How deep groups may nest.
const DEEPEST: usize = 100;

pub fn read(source: &str, flags: &str) -> Option<Tree> {
    if flags.contains('v') {
        return None;
    }
    let chars: Vec<char> = source.chars().collect();
    let (groups, names) = capturing_groups(&chars);
    let mut reading = Reading {
        chars,
        at: 0,
        icase: flags.contains('i'),
        dot_all: flags.contains('s'),
        unicode: flags.contains('u'),
        groups,
        names,
        opened: 0,
        around: Vec::new(),
        wide: Vec::new(),
    };
    let arms = reading.arms(0)?;
    if reading.at < reading.chars.len() {
        return None;
    }
    let items = one_of(arms);
    let counts = !reading.unicode && counts_pairs(&items);
    Some(Tree { items, groups, names: reading.names, wide: reading.wide, counts })
}

/// Whether a repetition with a least above 1, or with a most above 1, has a part in its rounds that takes half a pair.
fn counts_pairs(items: &[Item]) -> bool {
    items.iter().any(|item| match item {
        Item::Arms(arms) | Item::Look { arms, .. } => arms.iter().any(|arm| counts_pairs(arm)),
        Item::Loop { least, most, body, .. } => {
            let counted = *least > 1 || (*most > 1 && *most < usize::MAX);
            counts_pairs(body) || (counted && takes_pairs(body))
        }
        _ => false,
    })
}

fn takes_pairs(items: &[Item]) -> bool {
    items.iter().any(|item| match item {
        Item::One { set, .. } => set.pairs,
        Item::Arms(arms) => arms.iter().any(|arm| takes_pairs(arm)),
        Item::Loop { body, .. } => takes_pairs(body),
        _ => false,
    })
}

/// How many capturing groups there are, and the names: a `(` outside a class that is not `(?` or is `(?<name>`.
fn capturing_groups(chars: &[char]) -> (usize, Vec<(String, usize)>) {
    let (mut count, mut names, mut i, mut in_class) = (0, Vec::new(), 0, false);
    while i < chars.len() {
        match chars[i] {
            '\\' => i += 1,
            '[' => in_class = true,
            ']' => in_class = false,
            '(' if !in_class => {
                let next = |n: usize| chars.get(i + n).copied();
                let named = next(1) == Some('?') && next(2) == Some('<') && !matches!(next(3), Some('=' | '!'));
                count += usize::from(next(1) != Some('?') || named);
                if named {
                    names.push((chars[i + 3..].iter().take_while(|&&c| c != '>').collect(), count));
                }
            }
            _ => {}
        }
        i += 1;
    }
    (count, names)
}

fn one_of(mut arms: Vec<Sequence>) -> Sequence {
    if arms.len() == 1 {
        arms.remove(0)
    } else {
        vec![Item::Arms(arms)]
    }
}

struct Reading {
    chars: Vec<char>,
    at: usize,
    icase: bool,
    dot_all: bool,
    unicode: bool,
    groups: usize,
    names: Vec<(String, usize)>,
    opened: usize,
    /// The groups around the place being read.
    around: Vec<usize>,
    wide: Vec<Wide>,
}

impl Reading {
    fn peek(&self) -> Option<char> {
        self.chars.get(self.at).copied()
    }

    fn eat(&mut self, text: &str) -> bool {
        let is_next = text.chars().enumerate().all(|(i, c)| self.chars.get(self.at + i) == Some(&c));
        if is_next {
            self.at += text.chars().count();
        }
        is_next
    }

    fn arms(&mut self, depth: usize) -> Option<Vec<Sequence>> {
        if depth > DEEPEST {
            return None;
        }
        let (from, mut signs) = (self.at, Vec::new());
        let mut arms = vec![self.sequence(depth)?];
        while self.eat("|") {
            if arms.len() % MANY == 0 {
                signs.push(self.at - 1);
            }
            arms.push(self.sequence(depth)?);
        }
        if !signs.is_empty() {
            self.wide.push(Wide { from, signs, end: self.at });
        }
        Some(arms)
    }

    fn sequence(&mut self, depth: usize) -> Option<Sequence> {
        let mut items = Vec::new();
        while self.peek().is_some_and(|c| c != '|' && c != ')') {
            let from = self.at;
            let atom = self.atom(depth)?;
            let sign = self.at;
            let Some((least, most)) = self.counts() else {
                items.extend(atom);
                continue;
            };
            // Without `u` only the second half of a character past U+FFFF is repeated: `(?:🏆)+` says what is meant.
            if self.is_place(from) || (!self.unicode && self.chars[sign - 1] > '\u{ffff}') {
                return None;
            }
            let greedy = !self.eat("?");
            items.push(Item::Loop { least, most, greedy, body: atom, place: Place { from, sign, end: self.at } });
        }
        Some(items)
    }

    /// Whether the part at `from` asks for a place and takes nothing, which is not repeated. Only a lookahead can be, and
    /// not with `u`.
    fn is_place(&self, from: usize) -> bool {
        let begins = |sign: &str| sign.chars().eq(self.chars[from..].iter().copied().take(sign.len()));
        ["^", "$", r"\b", r"\B", "(?<=", "(?<!"].into_iter().any(begins) || (self.unicode && ["(?=", "(?!"].into_iter().any(begins))
    }

    /// `*`, `+`, `?`, `{n}`, `{n,}` or `{n,m}`, read past when it is one; another `{` is a text, the next atom.
    fn counts(&mut self) -> Option<(usize, usize)> {
        for (sign, counts) in [("*", (0, usize::MAX)), ("+", (1, usize::MAX)), ("?", (0, 1))] {
            if self.eat(sign) {
                return Some(counts);
            }
        }
        let from = self.at;
        if !self.eat("{") {
            return None;
        }
        let least = self.number();
        let counts = match (least, self.eat(",")) {
            (Some(n), false) => Some((n, n)),
            (Some(n), true) => Some((n, self.number().unwrap_or(usize::MAX))),
            _ => None,
        };
        if counts.is_some() && self.eat("}") {
            return counts;
        }
        self.at = from;
        None
    }

    fn number(&mut self) -> Option<usize> {
        let from = self.at;
        while self.peek().is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        let digits = &self.chars[from..self.at];
        let add = |n: usize, c: &char| n.saturating_mul(10).saturating_add(*c as usize - '0' as usize);
        (!digits.is_empty()).then(|| digits.iter().fold(0, add))
    }

    fn atom(&mut self, depth: usize) -> Option<Sequence> {
        let c = self.peek()?;
        self.at += 1;
        Some(vec![match c {
            '^' => Item::Start,
            '$' => Item::End,
            '(' => return self.group(depth),
            '[' => self.class()?,
            '.' if self.dot_all => Item::One { set: Set::ALL, known: true, text: None },
            '.' => Item::One { set: Set::of('\n').or(Set::of('\r')).or(Set::SOME_OTHER).inverted(), known: true, text: None },
            '\\' => self.escape()?,
            // A quantifier with nothing before it is no pattern.
            '*' | '+' | '?' => return None,
            _ => self.text(c),
        }])
    }

    /// A character that stands for itself.
    fn text(&self, c: char) -> Item {
        if !self.icase {
            return Item::One { set: Set::of(c), known: true, text: Some(c) };
        }
        // Two characters outside ASCII fold to `k` and `s` with `u`, so one of these is not one text.
        let sure = c.is_ascii() && !(self.unicode && matches!(c, 'k' | 'K' | 's' | 'S'));
        Item::One { set: Set::of(c).any_case(self.unicode), known: c.is_ascii() || !self.unicode, text: sure.then(|| c.to_ascii_lowercase()) }
    }

    fn group(&mut self, depth: usize) -> Option<Sequence> {
        let mut number = None;
        if self.eat("?") {
            let looks = [("=", true, false), ("!", true, true), ("<=", false, false), ("<!", false, true)];
            if let Some((_, ahead, not)) = looks.into_iter().find(|(sign, ..)| self.eat(sign)) {
                let arms = self.arms(depth + 1)?;
                return self.eat(")").then(|| vec![Item::Look { ahead, not, arms }]);
            }
            if self.eat("<") {
                while self.peek()? != '>' {
                    self.at += 1;
                }
                self.at += 1;
                self.opened += 1;
                number = Some(self.opened);
            } else if !self.eat(":") {
                return None;
            }
        } else {
            self.opened += 1;
            number = Some(self.opened);
        }
        self.around.extend(number);
        let mut items = one_of(self.arms(depth + 1)?);
        if !self.eat(")") {
            return None;
        }
        if let Some(number) = number {
            self.around.pop();
            items.insert(0, Item::Open(number));
            items.push(Item::Close(number));
        }
        Some(items)
    }

    /// The set of a class escape: `\d`, `\w`, `\s` and their opposites. Two characters outside ASCII fold to `k` and
    /// `s`: with `iu` the sets of `\w` and `\W` are not known.
    fn class_escape(&self, c: char) -> Option<(Set, bool)> {
        if self.icase && self.unicode && matches!(c, 'w' | 'W') {
            return Some((Set::ALL, false));
        }
        let set = match c.to_ascii_lowercase() {
            'd' => Set::range('0', '9'),
            'w' => Set::word(),
            's' => Set::range('\t', '\r').or(Set::of(' ')).or(Set::SOME_OTHER),
            _ => return None,
        };
        Some((if c.is_ascii_uppercase() { set.inverted() } else { set }, true))
    }

    fn escape(&mut self) -> Option<Item> {
        let c = self.peek()?;
        if let Some((set, known)) = self.class_escape(c) {
            self.at += 1;
            return Some(Item::One { set, known, text: None });
        }
        match c {
            'b' | 'B' => {
                self.at += 1;
                Some(Item::Word(c == 'b'))
            }
            '1'..='9' => {
                let number = self.number()?;
                // More than there are groups: an octal escape of old, not read.
                (number <= self.groups).then_some(number).and_then(|group| self.back(group))
            }
            'k' if !self.names.is_empty() => {
                self.at += 1;
                if !self.eat("<") {
                    return None;
                }
                let name: String = self.chars[self.at..].iter().take_while(|&&c| c != '>').collect();
                self.at += name.chars().count() + 1;
                let mut own = self.names.iter().filter(|(own, _)| *own == name);
                // A name may stand in two ways of a choice: its text is that of the one that took part.
                own.next().filter(|_| own.next().is_none()).and_then(|&(_, group)| self.back(group))
            }
            'p' | 'P' if self.unicode => {
                self.at += 1;
                self.property()?;
                Some(Item::One { set: Set::ALL, known: false, text: None })
            }
            _ => Some(match self.character_escape()? {
                Some(c) => self.text(c),
                None => Item::One { set: Set::SOME_OTHER, known: true, text: None },
            }),
        }
    }

    /// A group inside itself has no text yet, or that of its last round: `regress` finds nothing there.
    fn back(&self, group: usize) -> Option<Item> {
        (!self.around.contains(&group)).then_some(Item::Back(group))
    }

    fn property(&mut self) -> Option<()> {
        if !self.eat("{") {
            return None;
        }
        while self.peek()? != '}' {
            self.at += 1;
        }
        self.at += 1;
        Some(())
    }

    fn character_escape(&mut self) -> Option<Option<char>> {
        character_escape(&self.chars, &mut self.at, self.unicode)
    }

    fn class(&mut self) -> Option<Item> {
        let inverted = self.eat("^");
        let (mut set, mut known) = (Set::NONE, true);
        let mut escapes = Vec::new();
        while !self.eat("]") {
            let from = self.class_member()?;
            let to = if self.peek() == Some('-') && self.chars.get(self.at + 1).is_some_and(|&c| c != ']') {
                self.at += 1;
                Some(self.class_member()?)
            } else {
                None
            };
            set = set.or(match (from, to) {
                (Member::Set(set, sure), None) => {
                    known &= sure;
                    escapes.extend(sure.then_some(set));
                    set
                }
                (Member::One(c), None) => Set::of(c),
                (Member::One(a), Some(Member::One(b))) => Set::range(a, b),
                // `[\w-x]`: the hyphen stands for itself. The parts are not told apart here.
                _ => return None,
            });
        }
        if self.icase {
            known &= !(self.unicode && set.other);
            set = set.any_case(self.unicode);
        }
        // `[\s\S]`: both leave out some of the other characters, and together none.
        if escapes.iter().any(|set| escapes.contains(&set.inverted())) {
            (set, known) = (Set::ALL, true);
        }
        let set = match (inverted, known) {
            (false, _) => set,
            (true, true) => set.inverted(),
            (true, false) => Set::ALL,
        };
        Some(Item::One { set, known, text: None })
    }

    fn class_member(&mut self) -> Option<Member> {
        let c = self.peek()?;
        self.at += 1;
        if c != '\\' {
            return Some(Member::One(c));
        }
        let c = self.peek()?;
        if let Some((set, known)) = self.class_escape(c) {
            self.at += 1;
            return Some(Member::Set(set, known));
        }
        match c {
            'b' => {
                self.at += 1;
                Some(Member::One('\u{8}'))
            }
            'p' | 'P' if self.unicode => {
                self.at += 1;
                self.property()?;
                Some(Member::Set(Set::ALL, false))
            }
            // Half a pair: outside ASCII, and as the end of a range it is one too.
            _ => Some(self.character_escape()?.map_or(Member::One('\u{ffff}'), Member::One)),
        }
    }
}

enum Member {
    One(char),
    Set(Set, bool),
}

/// The character the escape at `at` stands for (`at` is behind its backslash), read past; the inner None is half of a
/// surrogate pair. None for an escape this module does not know: `\c`, an octal number, `\k` where no group has a name,
/// `\p` without `u`, and a letter that stands for itself.
pub fn character_escape(chars: &[char], at: &mut usize, unicode: bool) -> Option<Option<char>> {
    let c = *chars.get(*at)?;
    *at += 1;
    let next = chars.get(*at);
    let character = match c {
        't' => '\t',
        'n' => '\n',
        'v' => '\u{b}',
        'f' => '\u{c}',
        'r' => '\r',
        '0' if !next.is_some_and(char::is_ascii_digit) => '\0',
        'x' => return hex(chars, at, 2).map(char::from_u32),
        'u' if unicode && next == Some(&'{') => {
            *at += 1;
            let digits = chars[*at..].iter().position(|&c| c == '}')?;
            let code = hex(chars, at, digits)?;
            *at += 1;
            return Some(char::from_u32(code));
        }
        'u' => return hex(chars, at, 4).map(char::from_u32),
        _ if c.is_ascii_alphanumeric() => return None,
        _ => c,
    };
    Some(Some(character))
}

fn hex(chars: &[char], at: &mut usize, digits: usize) -> Option<u32> {
    let text: String = chars.get(*at..*at + digits)?.iter().collect();
    *at += digits;
    text.bytes().all(|b| b.is_ascii_hexdigit()).then(|| u32::from_str_radix(&text, 16).ok())?
}
