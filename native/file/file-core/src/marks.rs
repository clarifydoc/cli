//! The places of the words that the scans of a text begin at, found in one pass.
//!
//! Most texts hold none of them, and then no pattern of a scan runs. A word that stands in most texts (`select`) counts
//! only with what every match of its pattern has beside it. What is told here is where to look: the pattern decides.

use std::ops::Range;

use js_regex::Needles;
use model::{is_space, is_word_byte, trim_start};

/// What a word says may be found there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Mark(u8);

impl Mark {
    /// A name of a credential that is given a quoted value.
    pub const ASSIGNMENT: Mark = Mark(0);
    pub const CLOUD_KEY: Mark = Mark(1);
    pub const CODE_HOST_TOKEN: Mark = Mark(2);
    pub const CODE_LAB_TOKEN: Mark = Mark(3);
    pub const PAYMENT_KEY: Mark = Mark(4);
    pub const CHAT_TOKEN: Mark = Mark(5);
    pub const MAPS_KEY: Mark = Mark(6);
    pub const PRIVATE_KEY: Mark = Mark(7);
    /// The scheme of a database.
    pub const CONNECTION: Mark = Mark(8);
    /// A call that runs a query, with a text.
    pub const QUERY: Mark = Mark(9);
    /// A verb of a query.
    pub const STATEMENT: Mark = Mark(10);
    pub const EVAL: Mark = Mark(11);
    /// A note of work that is left to do.
    pub const TODO: Mark = Mark(12);
    /// What a bundler writes.
    pub const BUNDLE: Mark = Mark(13);
    /// What a generator writes.
    pub const GENERATED: Mark = Mark(14);
    /// What a licence says.
    pub const LICENCE: Mark = Mark(15);

    /// A mark that a language gives a meaning of its own, 0 to 15.
    pub const fn own(n: u8) -> Mark {
        assert!(n < 16, "a language has 16 marks of its own");
        Mark(16 + n)
    }
}

/// A word that a language looks for besides those of every text.
pub struct Word {
    /// In small letters. It is found in any case.
    pub text: &'static str,
    /// Its own (`Mark::own`), or one of every text that the word stands for as well.
    pub mark: Mark,
    /// Whether a match of the mark's pattern can hold the word that stands at these bytes of a text.
    pub counts: fn(&str, Range<usize>) -> bool,
}

impl Word {
    /// A word that every match of its mark's pattern holds.
    pub const fn of(text: &'static str, mark: Mark) -> Word {
        Word { text, mark, counts: |_, _| true }
    }
}

/// The words of every text, in small letters: each is found in any case, and `counts` asks for the case where a pattern
/// does. The number is its group in the search: the words of one share letters at the same of their first four places, so
/// that few other texts pass for one of them. A wrong group costs time, never a word.
const WORDS: [(&str, Mark, usize); 52] = [
    ("$antlr", Mark::GENERATED, 1),
    ("-begin ", Mark::PRIVATE_KEY, 6),
    ("://", Mark::CONNECTION, 7),
    ("aiza", Mark::MAPS_KEY, 3),
    ("akia", Mark::CLOUD_KEY, 0),
    ("api_key", Mark::ASSIGNMENT, 0),
    ("apikey", Mark::ASSIGNMENT, 0),
    ("asia", Mark::CLOUD_KEY, 0),
    ("bison", Mark::GENERATED, 2),
    ("delete", Mark::STATEMENT, 2),
    ("eval", Mark::EVAL, 0),
    ("execute", Mark::QUERY, 1),
    ("factory methods", Mark::GENERATED, 1),
    ("fixme", Mark::TODO, 2),
    ("fromsqlraw", Mark::QUERY, 0),
    ("generated", Mark::GENERATED, 2),
    ("gho_", Mark::CODE_HOST_TOKEN, 2),
    ("ghp_", Mark::CODE_HOST_TOKEN, 2),
    ("ghr_", Mark::CODE_HOST_TOKEN, 2),
    ("ghs_", Mark::CODE_HOST_TOKEN, 2),
    ("ghu_", Mark::CODE_HOST_TOKEN, 2),
    ("github_pat_", Mark::CODE_HOST_TOKEN, 3),
    ("glpat-", Mark::CODE_LAB_TOKEN, 3),
    ("hack", Mark::TODO, 1),
    ("insert", Mark::STATEMENT, 3),
    ("k_live_", Mark::PAYMENT_KEY, 3),
    ("licensed under the ", Mark::LICENCE, 3),
    ("llparse_blob", Mark::GENERATED, 3),
    ("opensource.org/licenses", Mark::LICENCE, 1),
    ("parcelrequire", Mark::BUNDLE, 4),
    ("passwd", Mark::ASSIGNMENT, 4),
    ("password", Mark::ASSIGNMENT, 4),
    ("permission is hereby", Mark::LICENCE, 2),
    ("preparestatement", Mark::QUERY, 5),
    ("private_key", Mark::ASSIGNMENT, 5),
    ("pwd", Mark::ASSIGNMENT, 5),
    ("query", Mark::QUERY, 5),
    ("released under the ", Mark::LICENCE, 2),
    ("schema fragment", Mark::GENERATED, 4),
    ("secret", Mark::ASSIGNMENT, 6),
    ("select", Mark::STATEMENT, 6),
    ("sqlcommand", Mark::QUERY, 4),
    ("system.register(", Mark::BUNDLE, 4),
    ("the mit license", Mark::LICENCE, 6),
    ("todo", Mark::TODO, 6),
    ("token", Mark::ASSIGNMENT, 6),
    ("tree_sitter", Mark::GENERATED, 5),
    ("update", Mark::STATEMENT, 5),
    ("webpack", Mark::BUNDLE, 6),
    ("xox", Mark::CHAT_TOKEN, 7),
    ("xxx", Mark::TODO, 7),
    ("you may use this code", Mark::LICENCE, 7),
];

/// The words that a text is searched for: those of every text and those of its language.
pub struct Words {
    needles: Needles,
    /// For each needle the words that begin with it. The search tells the shortest text that stands at a place, so a word
    /// that goes on behind another one is looked for where that one is.
    rows: Vec<Vec<Row>>,
}

struct Row {
    text: &'static str,
    mark: Mark,
    /// None for a word of every text, which `counts` judges.
    counts: Option<fn(&str, Range<usize>) -> bool>,
}

impl Words {
    pub fn new(own: &[Word]) -> Words {
        let shared = WORDS.iter().map(|&(text, mark, group)| (Row { text, mark, counts: None }, Some(group)));
        let own = own.iter().map(|word| (Row { text: word.text, mark: word.mark, counts: Some(word.counts) }, None));
        let mut all: Vec<(Row, Option<usize>)> = shared.chain(own).collect();
        // A word stands before those that begin with it, and one of every text before the same one of a language.
        all.sort_by_key(|(row, _)| row.text);
        let mut groups: Vec<usize> = Vec::new();
        let mut rows: Vec<Vec<Row>> = Vec::new();
        for (row, group) in all {
            match rows.last_mut() {
                Some(begun) if row.text.starts_with(begun[0].text) => begun.push(row),
                _ => {
                    // A word of a language goes to the group of the word before it, which mostly begins alike.
                    groups.push(group.or(groups.last().copied()).unwrap_or(0));
                    rows.push(vec![row]);
                }
            }
        }
        let needles = Needles::grouped(rows.iter().map(|rows| rows[0].text.as_bytes().into()).collect(), true, |n| groups[n]);
        Words { needles, rows }
    }
}

/// The marks of a text, in their order in it.
#[derive(Default)]
pub struct Marks {
    places: Vec<(usize, Mark)>,
    held: u32,
}

impl Marks {
    pub fn of(text: &str, words: &Words) -> Marks {
        let mut marks = Marks::default();
        let mut from = 0;
        while let Some((at, needle)) = words.needles.next(text.as_bytes(), from) {
            for (n, row) in words.rows[needle].iter().enumerate() {
                let end = at + row.text.len();
                // The first word is the needle itself.
                let stands = n == 0 || text.as_bytes().get(at..end).is_some_and(|word| word.eq_ignore_ascii_case(row.text.as_bytes()));
                if stands && row.counts.map_or_else(|| counts(row.mark, text, at, end), |counts| counts(text, at..end)) {
                    marks.places.push((at, row.mark));
                    marks.held |= 1 << row.mark.0;
                }
            }
            from = at + 1;
        }
        marks
    }

    pub fn has(&self, mark: Mark) -> bool {
        self.held >> mark.0 & 1 == 1
    }

    /// The places of a mark, first to last.
    pub fn places(&self, mark: Mark) -> impl Iterator<Item = usize> + '_ {
        self.places.iter().filter(move |place| place.1 == mark).map(|place| place.0)
    }
}

/// Whether a match of the mark's pattern can hold the word at `at..end`.
fn counts(mark: Mark, text: &str, at: usize, end: usize) -> bool {
    let word = &text[at..end];
    let in_word = |byte: Option<&u8>| byte.is_some_and(|b| is_word_byte(*b));
    let before = || in_word(text.as_bytes()[..at].last());
    // What stands behind the word and any white space.
    let behind = |from: usize| trim_start(&text[from..]);
    let quote = |rest: &str| trim_start(rest).starts_with(['"', '\'', '`']);
    match mark {
        Mark::ASSIGNMENT => behind(end).strip_prefix(['=', ':']).is_some_and(quote),
        Mark::CLOUD_KEY => word.bytes().all(|b| b.is_ascii_uppercase()),
        Mark::MAPS_KEY => word == "AIza",
        Mark::CODE_HOST_TOKEN | Mark::CODE_LAB_TOKEN | Mark::PAYMENT_KEY => word.bytes().all(|b| !b.is_ascii_uppercase()),
        Mark::CHAT_TOKEN => word == "xox" && text[end..].starts_with(['a', 'b', 'p', 'o', 's', 'r']),
        Mark::PRIVATE_KEY => text[..end].ends_with("-----BEGIN "),
        Mark::CONNECTION => SCHEMES.iter().any(|scheme| text[..at].ends_with(scheme)),
        Mark::QUERY => QUERY_ENDS.iter().any(|rest| {
            let name = text.as_bytes()[end..].get(..rest.len());
            name.is_some_and(|name| name.eq_ignore_ascii_case(rest.as_bytes())) && behind(end + rest.len()).strip_prefix('(').is_some_and(quote)
        }),
        Mark::STATEMENT => !before() && text[end..].starts_with(is_space),
        Mark::EVAL => word == "eval" && behind(end).starts_with('('),
        Mark::TODO => word.bytes().all(|b| b.is_ascii_uppercase()) && !before() && !in_word(text.as_bytes().get(end)),
        _ => true,
    }
}

/// What can stand between a word of a query and the end of the name that it is in, as in `executeQuery`. The name is not
/// read further than this: in a run of letters with a word at every fifth one that would be the rest of the run each time.
const QUERY_ENDS: [&str; 4] = ["", "Query", "Update", "SqlRaw"];

/// The ends of the schemes that a connection to a database is written with.
const SCHEMES: [&str; 12] = ["postgres", "postgresql", "mysql", "mariadb", "mongodb", "mongodb+srv", "redis", "rediss", "amqp", "amqps", "mssql", "sqlserver"];

#[cfg(test)]
mod tests {
    use super::*;

    fn marks(text: &str) -> Vec<(usize, Mark)> {
        Marks::of(text, &Words::new(&[])).places
    }

    #[test]
    fn the_words_stand_by_the_alphabet() {
        assert!(WORDS.is_sorted_by(|one, next| one.0 < next.0));
    }

    #[test]
    fn every_word_is_found_with_its_mark() {
        for (word, mark, _) in WORDS {
            // The least that a match of the mark has around the word, each in the case that its pattern asks for.
            let text = match mark {
                Mark::ASSIGNMENT => format!("Club{word} : 'goal'"),
                Mark::CLOUD_KEY => word.to_uppercase(),
                Mark::MAPS_KEY => "AIza".into(),
                Mark::CHAT_TOKEN => "xoxb-".into(),
                Mark::PRIVATE_KEY => "-----BEGIN ".into(),
                Mark::CONNECTION => "redis://".into(),
                Mark::QUERY => format!("{word} (\n'"),
                Mark::STATEMENT => format!("{word}\n"),
                Mark::EVAL => "eval (".into(),
                Mark::TODO => word.to_uppercase(),
                _ => word.into(),
            };
            assert_eq!(marks(&text).iter().map(|place| place.1).collect::<Vec<_>>(), [mark], "{text}");
        }
    }

    #[test]
    fn a_word_that_no_match_can_begin_at_is_no_mark() {
        let texts = [
            "token",
            "token: 5",
            "token\n",
            "akia ASIa",
            "aiza AIZA",
            "GHP_ GLPAT- sk_LIVE_",
            "xoxx xoxB",
            "-begin ",
            "----BEGIN ",
            "https://",
            "REDIS://",
            "query",
            "query-match('')",
            "queryMatch('')",
            "executeMatch('')",
            "execut\u{e9}('')",
            "query(5)",
            "preselect ",
            "select-club",
            "Eval( eval",
            "todo Hack TODOS _FIXME XXXX",
        ];
        for text in texts {
            assert_eq!(marks(text), [], "{text}");
        }
    }

    #[test]
    fn the_marks_are_told_first_to_last() {
        let words = Words::new(&[]);
        let marks = Marks::of("TODO select é HACK", &words);
        assert_eq!(marks.places(Mark::TODO).collect::<Vec<_>>(), [0, 15]);
        assert_eq!(marks.places(Mark::STATEMENT).collect::<Vec<_>>(), [5]);
        assert!(marks.has(Mark::TODO) && !marks.has(Mark::EVAL));
        // A word that begins inside another one.
        assert_eq!(Marks::of("client_secret_token: 'goal'", &words).places(Mark::ASSIGNMENT).collect::<Vec<_>>(), [14]);
    }

    #[test]
    fn a_language_brings_words_of_its_own() {
        const GOAL: Mark = Mark::own(0);
        const SCORE: Mark = Mark::own(15);
        let word = |text, mark, counts| Word { text, mark, counts };
        let words = Words::new(&[
            word("goal", GOAL, |text, at| text[at.end..].starts_with('!')),
            // One that goes on behind a word of every text, one behind an own word, and one that is a word of every text.
            word("query_goal", SCORE, |_, _| true),
            word("goalkeeper", SCORE, |_, _| true),
            word("todo", GOAL, |text, at| &text[at] == "todo"),
        ]);
        let marks = |text: &str| Marks::of(text, &words).places;
        assert_eq!(marks("goal Goal! GoalKeeper"), [(5, GOAL), (11, SCORE)]);
        assert_eq!(marks("query('') query_goal('')"), [(0, Mark::QUERY), (10, SCORE)]);
        assert_eq!(marks("TODO todo"), [(0, Mark::TODO), (5, GOAL)]);
        assert_eq!(marks("goa"), []);
        let marks = Marks::of("goal! password = ''", &words);
        assert!(marks.has(GOAL) && marks.has(Mark::ASSIGNMENT) && !marks.has(SCORE));
    }
}
