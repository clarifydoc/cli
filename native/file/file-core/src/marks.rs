//! The places of the words that the scans of a text begin at, found in one pass.
//!
//! Most texts hold none of them, and then no pattern of a scan runs. A word that stands in most texts (`select`) counts
//! only with what every match of its pattern has beside it. What is told here is where to look: the pattern decides.

use std::sync::LazyLock;

use js_regex::Needles;
use model::is_space;

/// What a word says may be found there.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Mark {
    /// A name of a credential that is given a quoted value.
    Assignment,
    CloudKey,
    CodeHostToken,
    CodeLabToken,
    PaymentKey,
    ChatToken,
    MapsKey,
    PrivateKey,
    /// The scheme of a database.
    Connection,
    /// A call that runs a query, with a text.
    Query,
    /// A verb of a query.
    Statement,
    Eval,
    /// A note of work that is left to do.
    Todo,
    /// What a bundler writes.
    Bundle,
    /// What a generator writes.
    Generated,
    /// What a licence says.
    Licence,
}

/// Every word in small letters: it is found in any case, and `counts` asks for the case where a pattern does.
const WORDS: [(&str, Mark); 52] = [
    ("$antlr", Mark::Generated),
    ("-begin ", Mark::PrivateKey),
    ("://", Mark::Connection),
    ("aiza", Mark::MapsKey),
    ("akia", Mark::CloudKey),
    ("api_key", Mark::Assignment),
    ("apikey", Mark::Assignment),
    ("asia", Mark::CloudKey),
    ("bison", Mark::Generated),
    ("delete", Mark::Statement),
    ("eval", Mark::Eval),
    ("execute", Mark::Query),
    ("factory methods", Mark::Generated),
    ("fixme", Mark::Todo),
    ("fromsqlraw", Mark::Query),
    ("generated", Mark::Generated),
    ("gho_", Mark::CodeHostToken),
    ("ghp_", Mark::CodeHostToken),
    ("ghr_", Mark::CodeHostToken),
    ("ghs_", Mark::CodeHostToken),
    ("ghu_", Mark::CodeHostToken),
    ("github_pat_", Mark::CodeHostToken),
    ("glpat-", Mark::CodeLabToken),
    ("hack", Mark::Todo),
    ("insert", Mark::Statement),
    ("k_live_", Mark::PaymentKey),
    ("licensed under the ", Mark::Licence),
    ("llparse_blob", Mark::Generated),
    ("opensource.org/licenses", Mark::Licence),
    ("parcelrequire", Mark::Bundle),
    ("passwd", Mark::Assignment),
    ("password", Mark::Assignment),
    ("permission is hereby", Mark::Licence),
    ("preparestatement", Mark::Query),
    ("private_key", Mark::Assignment),
    ("pwd", Mark::Assignment),
    ("query", Mark::Query),
    ("released under the ", Mark::Licence),
    ("schema fragment", Mark::Generated),
    ("secret", Mark::Assignment),
    ("select", Mark::Statement),
    ("sqlcommand", Mark::Query),
    ("system.register(", Mark::Bundle),
    ("the mit license", Mark::Licence),
    ("todo", Mark::Todo),
    ("token", Mark::Assignment),
    ("tree_sitter", Mark::Generated),
    ("update", Mark::Statement),
    ("webpack", Mark::Bundle),
    ("xox", Mark::ChatToken),
    ("xxx", Mark::Todo),
    ("you may use this code", Mark::Licence),
];

static NEEDLES: LazyLock<Needles> = LazyLock::new(|| Needles::new(WORDS.iter().map(|(word, _)| word.as_bytes().into()).collect(), true));

/// The marks of a text, in their order in it.
#[derive(Default)]
pub struct Marks {
    places: Vec<(usize, Mark)>,
    held: u32,
}

impl Marks {
    pub fn of(text: &str) -> Marks {
        let mut marks = Marks::default();
        let mut from = 0;
        while let Some((at, word)) = NEEDLES.next(text.as_bytes(), from) {
            let (word, mark) = WORDS[word];
            if counts(mark, text, at, at + word.len()) {
                marks.places.push((at, mark));
                marks.held |= 1 << mark as u32;
            }
            from = at + 1;
        }
        marks
    }

    pub fn has(&self, mark: Mark) -> bool {
        self.held >> mark as u32 & 1 == 1
    }

    /// The places of a mark, first to last.
    pub fn places(&self, mark: Mark) -> impl Iterator<Item = usize> + '_ {
        self.places.iter().filter(move |place| place.1 == mark).map(|place| place.0)
    }
}

/// Whether a match of the mark's pattern can hold the word at `at..end`.
fn counts(mark: Mark, text: &str, at: usize, end: usize) -> bool {
    let word = &text[at..end];
    let in_word = |byte: Option<&u8>| byte.is_some_and(|b| b.is_ascii_alphanumeric() || *b == b'_');
    let before = || in_word(text.as_bytes()[..at].last());
    // What stands behind the word and any white space.
    let behind = |from: usize| text[from..].trim_start_matches(is_space);
    let quote = |rest: &str| rest.trim_start_matches(is_space).starts_with(['"', '\'', '`']);
    match mark {
        Mark::Assignment => behind(end).strip_prefix(['=', ':']).is_some_and(quote),
        Mark::CloudKey => word.bytes().all(|b| b.is_ascii_uppercase()),
        Mark::MapsKey => word == "AIza",
        Mark::CodeHostToken | Mark::CodeLabToken | Mark::PaymentKey => word.bytes().all(|b| !b.is_ascii_uppercase()),
        Mark::ChatToken => word == "xox" && text[end..].starts_with(['a', 'b', 'p', 'o', 's', 'r']),
        Mark::PrivateKey => text[..end].ends_with("-----BEGIN "),
        Mark::Connection => SCHEMES.iter().any(|scheme| text[..at].ends_with(scheme)),
        Mark::Query => QUERY_ENDS.iter().any(|rest| {
            let name = text.as_bytes()[end..].get(..rest.len());
            name.is_some_and(|name| name.eq_ignore_ascii_case(rest.as_bytes())) && behind(end + rest.len()).strip_prefix('(').is_some_and(quote)
        }),
        Mark::Statement => !before() && text[end..].starts_with(is_space),
        Mark::Eval => word == "eval" && behind(end).starts_with('('),
        Mark::Todo => word.bytes().all(|b| b.is_ascii_uppercase()) && !before() && !in_word(text.as_bytes().get(end)),
        Mark::Bundle | Mark::Generated | Mark::Licence => true,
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
        Marks::of(text).places
    }

    #[test]
    fn the_words_stand_by_the_alphabet() {
        assert!(WORDS.is_sorted_by(|one, next| one.0 < next.0));
    }

    #[test]
    fn every_word_is_found_with_its_mark() {
        for (word, mark) in WORDS {
            // The least that a match of the mark has around the word, each in the case that its pattern asks for.
            let text = match mark {
                Mark::Assignment => format!("Club{word} : 'goal'"),
                Mark::CloudKey => word.to_uppercase(),
                Mark::MapsKey => "AIza".into(),
                Mark::ChatToken => "xoxb-".into(),
                Mark::PrivateKey => "-----BEGIN ".into(),
                Mark::Connection => "redis://".into(),
                Mark::Query => format!("{word} (\n'"),
                Mark::Statement => format!("{word}\n"),
                Mark::Eval => "eval (".into(),
                Mark::Todo => word.to_uppercase(),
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
        let marks = Marks::of("TODO select é HACK");
        assert_eq!(marks.places(Mark::Todo).collect::<Vec<_>>(), [0, 15]);
        assert_eq!(marks.places(Mark::Statement).collect::<Vec<_>>(), [5]);
        assert!(marks.has(Mark::Todo) && !marks.has(Mark::Eval));
        // A word that begins inside another one.
        assert_eq!(super::Marks::of("client_secret_token: 'goal'").places(Mark::Assignment).collect::<Vec<_>>(), [14]);
    }
}
