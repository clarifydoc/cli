//! What a statement in SQL touches: the tables it reads and writes and the routines it runs. The languages find such
//! statements in their own ways, in a string or in what a program is handed; what one says is the same for all.

use std::borrow::Cow;
use std::cell::OnceCell;

use js_regex::{dynamic, escape, js_regex, Match};
use lookup::{LookupMap, LookupSet};
use model::is_word_byte;

use crate::facts::DataSource;
use crate::flags::head;

/// A table or a routine that a statement touches.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Access {
    /// `SELECT`, `INSERT INTO`, `UPDATE` and so on, `EXEC` for a routine.
    pub verb: Cow<'static, str>,
    /// The table, or the routine.
    pub name: String,
    pub routine: bool,
    /// It is read beside what the statement is about.
    pub joined: bool,
}

const EXEC: Cow<str> = Cow::Borrowed("EXEC");
const SELECT: Cow<str> = Cow::Borrowed("SELECT");

impl Access {
    /// The record of it, named for its verb. A table is an entity of its own, a routine is none.
    // port: src/extractors/plugins/shared/sql-string-sources.ts#sqlAccessRow@f778c767e013
    pub fn record(self, line: u32) -> DataSource<'static> {
        let table = (!self.routine).then(|| Cow::Owned(self.name.clone()));
        let access = if self.routine { None } else { verb_access(&self.verb) };
        let (routine, joined) = (self.routine, self.joined);
        DataSource {
            kind: "database",
            name: self.verb,
            target: Some(self.name.into()),
            routine,
            access,
            entity: table,
            joined,
            line,
            order: vec![("access", "routine")],
            ..DataSource::default()
        }
    }
}

/// Whether a statement that begins with these words reads or writes. One that changes the tables themselves does neither.
// port: src/extractors/plugins/shared/db-access.ts#sqlVerbAccess@fcc0ac6473ed
pub fn verb_access(verb: &str) -> Option<&'static str> {
    match verb.split(' ').next() {
        Some("SELECT") => Some("read"),
        Some("INSERT" | "UPDATE" | "DELETE" | "REPLACE" | "MERGE" | "UPSERT" | "TRUNCATE") => Some("write"),
        _ => None,
    }
}

/// Whether the text has a statement in it that is read here.
// port: src/extractors/plugins/shared/sql-string-sources.ts#opensStatement@3067b97213ed
// port: src/extractors/plugins/shared/sql-string-sources.ts#SQL_START_RE@e5a84b6d123f
// port: src/extractors/plugins/shared/sql-string-sources.ts#CTE_START_RE@a16ef0c2dc9c
pub fn opens_statement(text: &str) -> bool {
    first_verb(text).is_some()
        || js_regex!(r#"^\s*WITH(?:\s+RECURSIVE)?\s+["\x60[]?\w+["\x60\]]?\s*(?:\([^)]*\))?\s+AS\s*\("#, "i").test(text)
        || procedure_call(text).is_some()
}

fn first_verb(text: &str) -> Option<Match<'_>> {
    js_regex!(r"\b(SELECT|INSERT\s+OVERWRITE(?:\s+(?:TABLE|INTO)\b)?(?!\s+(?:LOCAL\s+)?DIRECTORY\b)|INSERT\s+(?:OR\s+\w+\s+)?(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*INTO|UPDATE(?:\s+(?:LOW_PRIORITY|IGNORE)\b)*|DELETE\s+(?:(?:LOW_PRIORITY|QUICK|IGNORE)\s+)*FROM|DELETE\s+(?:TOP\s*\([^)]*\)\s*(?:PERCENT\s+)?)?\w+\s+FROM|REPLACE\s+(?:(?:LOW_PRIORITY|DELAYED)\s+)?INTO|MERGE\s+INTO|TRUNCATE\s+TABLE|CREATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE)\b", "i")
        .exec(text, 0)
}

/// Every table and routine the text touches, one statement after the other. The same access twice is one.
// port: src/extractors/plugins/shared/sql-string-sources.ts#statementAccesses@c15f8ab22c7f
pub fn accesses(text: &str) -> Vec<Access> {
    if !js_regex!(r";|--|\/\*").test(text) {
        return accesses_of_one(text);
    }
    let mut seen = LookupSet::new();
    let mut found = Vec::new();
    for statement in statements(text) {
        for access in accesses_of_one(&statement) {
            if seen.insert((access.verb.clone(), access.routine, access.name.to_uppercase())) {
                found.push(access);
            }
        }
    }
    found
}

/// What the text is about: the words that say what is done, and the table. A routine that is read from gives way to the first
/// table beside it, one that is only run has none.
// port: src/extractors/plugins/shared/sql-string-sources.ts#tableFrom@f31cb39e1132
pub fn table_from(text: &str) -> Option<(Cow<'static, str>, String)> {
    let mut all = accesses(text).into_iter();
    let first = all.next()?;
    if !first.routine {
        return Some((first.verb, first.name));
    }
    if procedure_call(text).is_some() {
        return None;
    }
    all.find(|access| !access.routine).map(|access| (SELECT, access.name))
}

/// The tables of a text beside its own, by the last part of their names, each once and with what is done to it.
// port: src/extractors/plugins/shared/sql-string-sources.ts#joinedTableRows@1720bc3d18f5
pub fn joined_tables(text: &str, own: &str) -> Vec<(Option<&'static str>, String)> {
    let last = |name: &str| name.rsplit('.').next().unwrap_or_default().to_owned();
    let mut seen = LookupSet::from_iter([last(own).to_lowercase()]);
    let mut tables = Vec::new();
    for access in accesses(text).into_iter().filter(|access| !access.routine) {
        let table = last(&access.name);
        if seen.insert(table.to_lowercase()) {
            tables.push((verb_access(&access.verb), table));
        }
    }
    tables
}

/// The statements of a text without its comments, each of which leaves a space. A `;` in a literal ends none, and a sign
/// opens a literal only where the one that closes it is there.
// port: src/extractors/plugins/shared/sql-string-sources.ts#splitStatements@08ba3c372952
fn statements(text: &str) -> Vec<String> {
    let bytes = text.as_bytes();
    let byte = |at: usize| bytes.get(at).copied().unwrap_or(0);
    let mut found = Vec::new();
    let mut statement = String::new();
    // What is not in the statement yet begins here.
    let mut from = 0;
    let mut at = 0;
    let mut unclosed = LookupSet::new();
    while at < bytes.len() {
        match bytes[at] {
            // `a--1` is a sum.
            b'-' if byte(at + 1) == b'-' && !(at > 0 && (is_word_byte(bytes[at - 1]) || bytes[at - 1] == b')') && byte(at + 2).is_ascii_digit()) => {
                statement.push_str(&text[from..at]);
                statement.push(' ');
                at += 2;
                // A line ends at its break, also at one that is written `\n`.
                while at < bytes.len() && !matches!(bytes[at], b'\n' | b'\r') && !(bytes[at] == b'\\' && matches!(byte(at + 1), b'n' | b'r')) {
                    at += 1;
                }
                from = at;
            }
            b'/' if byte(at + 1) == b'*' => {
                statement.push_str(&text[from..at]);
                statement.push(' ');
                at = text[at + 2..].find("*/").map_or(bytes.len(), |end| at + 2 + end + 2);
                from = at;
            }
            b';' => {
                statement.push_str(&text[from..at]);
                found.push(std::mem::take(&mut statement));
                at += 1;
                from = at;
            }
            open @ (b'\'' | b'"' | b'`' | b'[') => match if unclosed.contains(&open) { None } else { closed(bytes, at) } {
                Some(end) => at = end + 1,
                None => {
                    unclosed.insert(open);
                    at += 1;
                }
            },
            _ => at += 1,
        }
    }
    statement.push_str(&text[from..]);
    found.push(statement);
    found
}

/// Where the literal that opens at a place ends.
fn closed(bytes: &[u8], at: usize) -> Option<usize> {
    let quote = bytes[at] == b'\'';
    let close = if bytes[at] == b'[' { b']' } else { bytes[at] };
    let mut end = at + 1;
    loop {
        while *bytes.get(end)? != close {
            end += if quote && bytes[end] == b'\\' { 2 } else { 1 };
        }
        // Twice the sign inside a literal is the sign.
        if !quote || bytes.get(end + 1) != Some(&close) {
            return Some(end);
        }
        end += 2;
    }
}

/// What one statement touches: first what it is about, the table it writes or the first source of a read, then the others.
// port: src/extractors/plugins/shared/sql-string-sources.ts#statementAccessesOne@305598a640e0
// port: src/extractors/plugins/shared/sql-string-sources.ts#SYSTEM_QUALIFIED_RE@7a3bb01b4c0b
// port: src/extractors/plugins/shared/sql-string-sources.ts#VERB_MODIFIER_RE@8704ee8963ec
// port: src/extractors/plugins/shared/sql-string-sources.ts#WRITE_RE@dd5e9c1d86e9
// port: src/extractors/plugins/shared/sql-string-sources.ts#CREATE_DROP_RE@0b72e8a2c7cd
fn accesses_of_one(text: &str) -> Vec<Access> {
    let statement =
        js_regex!(r#"\b(information_schema|pg_catalog|performance_schema|mysql|sys|master|msdb)\s*\.\s*(?:\x60([^\x60]+)\x60|"([^"]+)"|\[([^\]]+)\])"#, "gi")
            .replace_with(text, |found| [found.get(1).unwrap_or_default(), ".", found.first_of(2..=4).unwrap_or_default()].concat());
    let statement = statement.as_str();
    if let Some(name) = procedure_call(statement) {
        return vec![Access { verb: EXEC, name: name.to_string(), routine: true, joined: false }];
    }
    let Some((start, word)) = statement_start(statement) else { return Vec::new() };
    let own = &statement[start..];
    // A write behind its tables of one statement reads what those read.
    let with = start > 0 && opens_with(statement).is_some() && !starts_with(word, "SELECT");
    let with = with.then(|| js_regex!(r"\bWITH\b", "i").exec(statement, 0)).flatten();
    let sources = with.map_or(own, |with| &statement[with.start()..]);
    let verb = js_regex!(r"\s+(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|QUICK|IGNORE)\b", "g").replace(&*word.to_uppercase(), "");
    let verb = js_regex!(r"\s+", "g").replace(&*verb, " ");
    let verb = js_regex!(r"^DELETE\b.*\bFROM$").replace(&*verb, "DELETE FROM");
    let given = given_names(statement);
    let aliases = OnceCell::new();
    let aliases = || aliases.get_or_init(|| source_aliases(sources));
    let mut found = Found::default();

    if verb != "SELECT" {
        if verb.starts_with("UPDATE") && !js_regex!(r"\bSET\b", "i").test(own) {
            return Vec::new();
        }
        let write = js_regex!(r#"^(INSERT\s+OVERWRITE(?:\s+(?:TABLE|INTO)\b)?(?!\s+(?:LOCAL\s+)?DIRECTORY\b)|INSERT\s+(?:OR\s+\w+\s+)?(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*INTO|UPDATE(?:\s+(?:LOW_PRIORITY|IGNORE)\b)*|DELETE\s+(?:(?:LOW_PRIORITY|QUICK|IGNORE)\s+)*FROM|REPLACE\s+(?:(?:LOW_PRIORITY|DELAYED)\s+)?INTO|MERGE\s+INTO|TRUNCATE\s+TABLE|ALTER\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))"#, "iu")
            .exec(own, 0)
            .or_else(|| js_regex!(r#"^(CREATE\s+TABLE|DROP\s+TABLE)\s+(?:IF\s+(?:NOT\s+)?EXISTS\s+)?(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))"#, "iu").exec(own, 0));
        let mut written = write.as_ref().and_then(|write| write.first_of(2..=5));
        let deleted = write.is_none().then(|| js_regex!(r"^DELETE\s+(?:TOP\s*\([^)]*\)\s*(?:PERCENT\s+)?)?(\w+)\s+FROM\b", "i").first_group(own)).flatten();
        if let Some(name) = deleted {
            // Only a name that a source has: `Delete item from cart` is no statement.
            written = aliases().get(&*name.to_lowercase()).copied().or_else(|| is_source(name, sources).then_some(name));
            if written.is_none() {
                return Vec::new();
            }
        }
        if let Some(name) = written.filter(|name| verb.starts_with("UPDATE") && name.bytes().all(is_word_byte)) {
            written = aliases().get(&*name.to_lowercase()).copied().or(written);
        }
        let Some(table) = table_name(written, &given) else {
            // Where the table is a hole, what it is filled from is still read.
            let select = verb.starts_with("INSERT OVERWRITE").then(|| js_regex!(r"\bSELECT\b", "i").exec(own, 0)).flatten();
            return select.filter(|select| select.start() > 0).map_or_else(Vec::new, |select| accesses_of_one(&own[select.start()..]));
        };
        let verb = if verb.starts_with("INSERT") { Cow::Borrowed("INSERT INTO") } else { verb.clone().into() };
        found.add(verb, table, false, false);
    }

    let mut named: Vec<Named> = sources_of(sources, &verb)
        .into_iter()
        .filter_map(|source| {
            let name = if source.routine {
                routine_name(Some(source.name))
            } else if source.name.split_once('.').is_some_and(|(head, _)| !head.is_empty() && aliases().contains_key(&*head.to_lowercase())) {
                // A path from the name of a source.
                None
            } else {
                table_name(Some(source.name), &given)
            };
            name.map(|name| Named { name, ..source })
        })
        .collect();
    if verb == "SELECT" {
        if named.is_empty() {
            return Vec::new();
        }
        let own = named.remove(named.iter().position(|source| source.top).unwrap_or(0));
        found.add(if own.routine { EXEC } else { SELECT }, own.name, own.routine, false);
    }
    for source in named {
        found.add(if source.routine { EXEC } else { SELECT }, source.name, source.routine, true);
    }
    found.accesses
}

/// The accesses of a statement, each name once.
#[derive(Default)]
struct Found {
    accesses: Vec<Access>,
    seen: LookupSet<(bool, String)>,
}

impl Found {
    fn add(&mut self, verb: Cow<'static, str>, name: &str, routine: bool, joined: bool) {
        if self.seen.insert((routine, name.to_uppercase())) {
            self.accesses.push(Access { verb, name: name.to_string(), routine, joined });
        }
    }
}

/// A name where a statement has a source.
struct Named<'t> {
    name: &'t str,
    routine: bool,
    /// It stands in no parentheses.
    top: bool,
}

/// What stands behind each `FROM`, `JOIN` and `USING` of a statement and behind the commas there. A name with a parenthesis
/// is a routine.
// port: src/extractors/plugins/shared/sql-string-sources.ts#FROM_JOIN_RE@43c74dad10fd
fn sources_of<'t>(sql: &'t str, verb: &str) -> Vec<Named<'t>> {
    let mut scopes = Scopes::of(sql);
    let mut found = Vec::new();
    let has_where = js_regex!(r"\bWHERE\b", "i").test(sql);
    // Of another statement it names columns, or how one is converted.
    let using = verb.starts_with("DELETE") || verb.starts_with("MERGE");
    let from_join = js_regex!(
        r#"(?<!\bDISTINCT\s+)\b(?:FROM|JOIN(?:\s+FETCH)?|USING)\s+(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))\s*(\()?"#,
        "giu"
    );
    for source in from_join.match_all(sql) {
        let (in_scope, top) = scopes.at(source.start());
        let (word, routine) = (source.as_str(), source.get(5).is_some());
        if !in_scope || (starts_with(word, "USING") && !using) {
            continue;
        }
        found.push(Named { name: source.first_of(1..=4).unwrap_or_default(), routine, top });
        let behind = &sql[source.end()..];
        if !routine && starts_with(word, "JOIN") {
            if let Some(comma) = comma_after_on(behind) {
                comma_sources(&behind[comma..], top, &mut found);
            }
        } else if !routine && has_where && (starts_with(word, "FROM") || starts_with(word, "USING")) {
            // Without a `WHERE` it can be prose: `Select friends from Stadium, Garage`.
            comma_sources(behind, top, &mut found);
        }
    }
    found
}

/// The sources that a text begins with, each behind a comma. Behind a routine none is looked for.
// port: src/extractors/plugins/shared/sql-string-sources.ts#COMMA_SOURCE_RE@41ca13d1146a
fn comma_sources<'t>(mut rest: &'t str, top: bool, found: &mut Vec<Named<'t>>) {
    let comma = js_regex!(
        r#"^\s*(?:(?:AS\s+)?(?!(?:WHERE|JOIN|INNER|LEFT|RIGHT|FULL|CROSS|NATURAL|ORDER|GROUP|ON|UNION|HAVING|LIMIT|FOR|INTO|SET|VALUES|PLAN|ROWS|FETCH|OFFSET)\b)\w+)?\s*,\s*(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))\s*(\()?"#,
        "iu"
    );
    while let Some(source) = comma.exec(rest, 0) {
        let routine = source.get(5).is_some();
        found.push(Named { name: source.first_of(1..=4).unwrap_or_default(), routine, top });
        if routine {
            break;
        }
        rest = &rest[source.end()..];
    }
}

/// Which parentheses are open at a place. The places are asked for in their order.
// port: src/extractors/plugins/shared/sql-string-sources.ts#sourceScopes@a41d717d8836
struct Scopes<'t> {
    sql: &'t str,
    at: usize,
    in_quote: bool,
    /// For each open parenthesis, whether a query of its own stands in it.
    open: Vec<bool>,
}

impl<'t> Scopes<'t> {
    fn of(sql: &'t str) -> Self {
        Scopes { sql, at: 0, in_quote: false, open: Vec::new() }
    }

    /// Whether a source of the statement can be named there, in no literal and no arguments, and whether no parenthesis is
    /// open.
    fn at(&mut self, place: usize) -> (bool, bool) {
        for (at, byte) in self.sql.bytes().enumerate().take(place).skip(self.at) {
            match byte {
                b'\'' => self.in_quote = !self.in_quote,
                b'(' if !self.in_quote => self.open.push(js_regex!(r"^\(\s*(?:SELECT|WITH)\b", "i").test(head(&self.sql[at..], 80))),
                b')' if !self.in_quote => drop(self.open.pop()),
                _ => {}
            }
        }
        self.at = place;
        // The other side counts them in 16 bits.
        (!self.in_quote && self.open.last().is_none_or(|query| *query), self.open.len() as u16 == 0)
    }
}

/// Behind the table of a `JOIN`: where the comma stands that ends its `ON`, unless something else does.
// port: src/extractors/plugins/shared/sql-string-sources.ts#commaAfterOn@3bbcf131451d
// port: src/extractors/plugins/shared/sql-string-sources.ts#ON_ENDS_RE@6f876cb5d088
fn comma_after_on(rest: &str) -> Option<usize> {
    let on = js_regex!(r"^\s*(?:(?:AS\s+)?(?!ON\b)\w+\s+)?ON\b", "i").exec(rest, 0)?;
    let ends = js_regex!(
        r"^(?:JOIN|INNER|LEFT|RIGHT|FULL|CROSS|NATURAL|OUTER|WHERE|GROUP|ORDER|HAVING|UNION|LIMIT|OFFSET|FETCH|EXCEPT|INTERSECT|WINDOW|FOR|RETURNING|SET)\b",
        "i"
    );
    let bytes = rest.as_bytes();
    let (mut depth, mut in_quote) = (0, false);
    for at in on.end()..bytes.len() {
        match bytes[at] {
            b'\'' => in_quote = !in_quote,
            _ if in_quote => {}
            b'(' => depth += 1,
            b')' if depth == 0 => return None,
            b')' => depth -= 1,
            _ if depth > 0 => {}
            b';' => return None,
            b',' => return Some(at),
            byte if byte.is_ascii_alphabetic() && !is_word_byte(bytes[at - 1]) && ends.test(head(&rest[at..], 12)) => return None,
            _ => {}
        }
    }
    None
}

/// Where a statement begins, and its verb. One that names tables of its own first is the write behind them.
// port: src/extractors/plugins/shared/sql-string-sources.ts#statementStart@a5ef36bdba00
// port: src/extractors/plugins/shared/sql-string-sources.ts#SQL_START_AT_RE@3b607d102ba4
fn statement_start(statement: &str) -> Option<(usize, &str)> {
    let first = first_verb(statement)?;
    let first = (first.start(), first.get(1).unwrap_or_default());
    let Some(with) = opens_with(statement).filter(|_| first.1.eq_ignore_ascii_case("SELECT")) else { return Some(first) };
    let bytes = statement.as_bytes();
    let (mut depth, mut in_quote) = (0, false);
    for at in with..bytes.len() {
        match bytes[at] {
            b'\'' => in_quote = !in_quote,
            _ if in_quote => {}
            b'(' => depth += 1,
            b')' => depth -= 1,
            byte if depth == 0 && byte.is_ascii_alphabetic() && !is_word_byte(bytes[at - 1]) => {
                let verb = js_regex!(r"^\b(SELECT|INSERT\s+OVERWRITE(?:\s+(?:TABLE|INTO)\b)?(?!\s+(?:LOCAL\s+)?DIRECTORY\b)|INSERT\s+(?:OR\s+\w+\s+)?(?:(?:LOW_PRIORITY|DELAYED|HIGH_PRIORITY|IGNORE)\s+)*INTO|UPDATE(?:\s+(?:LOW_PRIORITY|IGNORE)\b)*|DELETE\s+(?:(?:LOW_PRIORITY|QUICK|IGNORE)\s+)*FROM|DELETE\s+(?:TOP\s*\([^)]*\)\s*(?:PERCENT\s+)?)?\w+\s+FROM|REPLACE\s+(?:(?:LOW_PRIORITY|DELAYED)\s+)?INTO|MERGE\s+INTO|TRUNCATE\s+TABLE|CREATE\s+TABLE|DROP\s+TABLE|ALTER\s+TABLE)\b", "i")
                    .first_group(head(&statement[at..], 40));
                match verb {
                    Some(verb) if verb.eq_ignore_ascii_case("SELECT") => return Some(first),
                    Some(verb) => return Some((at, verb)),
                    None => {}
                }
            }
            _ => {}
        }
    }
    Some(first)
}

/// The end of the `WITH` that a statement opens with.
fn opens_with(statement: &str) -> Option<usize> {
    js_regex!(r"^\s*\(?\s*WITH\b", "i").exec(statement, 0).map(|with| with.end())
}

/// The names of the tables a statement makes for itself, in capitals: `WITH x AS (…)`.
// port: src/extractors/plugins/shared/sql-string-sources.ts#cteNames@40faca05b227
fn given_names(statement: &str) -> LookupSet<String> {
    if !js_regex!(r"\bWITH\b", "i").test(statement) {
        return LookupSet::new();
    }
    js_regex!(r#"(?:\bWITH(?:\s+RECURSIVE)?|,)\s*["`[]?(\w+)["`\]]?\s*(?:\([^)]*\))?\s+AS\s*(?:NOT\s+)?(?:MATERIALIZED\s+)?\("#, "gi")
        .match_all(statement)
        .filter_map(|given| given.get(1).map(str::to_uppercase))
        .collect()
}

/// The names that the sources of a statement are given, in small letters.
// port: src/extractors/plugins/shared/sql-string-sources.ts#sourceAliases@5e4d0c48904b
// port: src/extractors/plugins/shared/sql-string-sources.ts#CLAUSE_WORD_RE@9dcbf57e51d7
fn source_aliases(sql: &str) -> LookupMap<String, &str> {
    let mut aliases = LookupMap::new();
    let source = js_regex!(
        r#"\b(?:FROM|JOIN|USING)\s+(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))\s+(?:AS\s+)?([A-Za-z_]\w*)"#,
        "giu"
    );
    for source in source.match_all(sql) {
        let (Some(name), Some(alias)) = (source.first_of(1..=4), source.get(5)) else { continue };
        if !js_regex!(r"^(?:WHERE|JOIN|INNER|LEFT|RIGHT|FULL|OUTER|CROSS|NATURAL|ORDER|GROUP|ON|UNION|HAVING|LIMIT|FOR|INTO|SET|VALUES|PLAN|ROWS|FETCH|OFFSET|USING|WITH|WINDOW|EXCEPT|INTERSECT|RETURNING|STRAIGHT_JOIN|APPLY|AND|OR|WHEN|THEN|AS|FROM)$", "i").test(alias) {
            aliases.insert(alias.to_lowercase(), name);
        }
    }
    aliases
}

/// Whether a source of the statement has this name.
fn is_source(name: &str, sql: &str) -> bool {
    let pattern = [r#"\b(?:FROM|JOIN)\s+(?:[\w$\[\]"`]+\.)*[\["`]?"#, &escape(name), r#"[\]"`]?(?![\w$])"#].concat();
    dynamic(&pattern, "i").expect("a name of letters is a pattern").test(sql)
}

/// The routine that the statement runs and does nothing else.
// port: src/extractors/plugins/shared/sql-string-sources.ts#procedureCall@2b28fbccfaec
// port: src/extractors/plugins/shared/sql-string-sources.ts#EXECUTE_PROCEDURE_RE@b14395ae5632
// port: src/extractors/plugins/shared/sql-string-sources.ts#CALL_RE@ad522d04acc9
// port: src/extractors/plugins/shared/sql-string-sources.ts#EXEC_RE@d9313fbf2bc8
fn procedure_call(statement: &str) -> Option<&str> {
    let procedure = js_regex!(
        r#"\bEXECUTE\s+PROCEDURE\s+(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))"#,
        "iu"
    );
    if let Some(call) = procedure.exec(statement, 0) {
        return routine_name(call.first_of(1..=4));
    }
    let call = js_regex!(
        r#"^\s*\{?\s*CALL\s+(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))\s*\("#,
        "iu"
    );
    if let Some(call) = call.exec(statement, 0) {
        return routine_name(call.first_of(1..=4));
    }
    let exec = js_regex!(
        r#"^\s*EXEC(?:UTE)?\s+(?!(?:IMMEDIATE|BLOCK|STATEMENT|AS|sp_executesql)\b)(?:@\w+\s*=\s*)?(?:(?:\[[^\]]+\]|"[^"]+"|\x60[^\x60]+\x60|[\p{L}\p{M}\p{N}_]+)\.(?=[\["\x60]))?(?:\[([^\]]+)\]|"([^"]+)"|\x60([^\x60]+)\x60|([\p{L}\p{M}\p{N}_.]+(?:\$[\p{L}\p{M}\p{N}_.$]*)?))"#,
        "iu"
    );
    let exec = exec.exec(statement, 0)?;
    let name = exec.first_of(1..=4)?;
    // Prose opens with `Execute` too: a routine is spelled as one or has arguments.
    let is_spelled = exec.as_str().contains('[') || name.contains(['.', '_', '$']) || js_regex!(r"^\s*[(@:?]").test(&statement[exec.end()..]);
    if is_spelled {
        routine_name(Some(name))
    } else {
        None
    }
}

/// The name, unless it is one of the database's own.
// port: src/extractors/plugins/shared/sql-string-sources.ts#routineName@9b7a04447824
fn routine_name(name: Option<&str>) -> Option<&str> {
    let name = name?;
    let upper = name.to_uppercase();
    let is_own = is_no_table(name) || BUILTIN_SOURCES.contains(&&*upper) || SQL_FUNCTIONS.contains(&&*upper);
    (!is_own && js_regex!(r"^[A-Za-z_][\w.$]*$").test(name)).then_some(name)
}

/// The name, unless it is a word of the language, a table of the statement alone, or the database's or a tool's own.
// port: src/extractors/plugins/shared/sql-string-sources.ts#tableName@1a84ee4ada29
// port: src/extractors/plugins/shared/sql-string-sources.ts#SYSTEM_RELATION_RE@1e37829e896c
// port: src/extractors/plugins/shared/sql-string-sources.ts#BOOKKEEPING_TABLE_RE@57a6136f5e6b
fn table_name<'t>(name: Option<&'t str>, given: &LookupSet<String>) -> Option<&'t str> {
    let name = name?;
    let is_none = is_no_table(name)
        || given.contains(&name.to_uppercase())
        || js_regex!(r"^(?:(?:RDB|MON|SEC|G?V)\$|sqlite_(?:master|schema|sequence|temp_master|stat\d)$|pragma_\w+$|(?:information_schema|pg_catalog|performance_schema|mysql|sys|master|msdb)\.|pg_\w+$)", "i")
            .test(name)
        || js_regex!(r#"^(?:[\w"`[\]]+\.)?["`[]?(?:alembic_version|flyway_schema_history|schema_migrations|ar_internal_metadata|__EFMigrationsHistory|knex_migrations(?:_lock)?|SequelizeMeta|_prisma_migrations|doctrine_migration_versions|databasechangelog(?:lock)?)["`\]]?$"#, "i")
            .test(name)
        || name.ends_with('.')
        || js_regex!(r"%[-+# 0-9.]*[sdvqTxX]").test(name);
    (!is_none).then_some(name)
}

/// `Order` and `Group` are the names of entities, `ORDER` and `GROUP` words of the language.
// port: src/extractors/plugins/shared/sql-string-sources.ts#notATable@b1b4fadd2331
// port: src/extractors/plugins/shared/sql-string-sources.ts#ENTITY_SPELLING@81eb7d8f82fb
fn is_no_table(name: &str) -> bool {
    !matches!(name, "Order" | "Group") && NOT_A_TABLE.contains(&&*name.to_uppercase())
}

fn starts_with(text: &str, word: &str) -> bool {
    text.get(..word.len()).is_some_and(|start| start.eq_ignore_ascii_case(word))
}

/// What the database has of its own where a routine can stand.
// port: src/extractors/plugins/shared/sql-string-sources.ts#BUILTIN_SOURCES@c2ca36ac310b
#[rustfmt::skip]
const BUILTIN_SOURCES: [&str; 29] = [
    "GENERATE_SERIES", "UNNEST", "JSON_EACH", "JSONB_EACH", "JSON_ARRAY_ELEMENTS", "JSONB_ARRAY_ELEMENTS", "JSON_TO_RECORDSET",
    "JSONB_TO_RECORDSET", "JSON_POPULATE_RECORDSET", "JSONB_POPULATE_RECORDSET", "JSON_TABLE", "XMLTABLE", "OPENJSON", "OPENROWSET",
    "OPENQUERY", "OPENXML", "OPENDATASOURCE", "STRING_SPLIT", "REGEXP_SPLIT_TO_TABLE", "TABLE", "LATERAL", "VALUES", "ONLY", "FLATTEN",
    "READ_CSV", "READ_CSV_AUTO", "READ_PARQUET", "READ_JSON", "PRAGMA_TABLE_INFO",
];

/// Its functions.
// port: src/extractors/plugins/shared/sql-string-sources.ts#SQL_FUNCTIONS@401649dcdbfc
#[rustfmt::skip]
const SQL_FUNCTIONS: [&str; 34] = [
    "COALESCE", "NULLIF", "IFNULL", "ISNULL", "NVL", "NVL2", "CAST", "CONVERT", "GREATEST", "LEAST", "SUM", "COUNT", "MAX", "MIN", "AVG",
    "CONCAT", "LOWER", "UPPER", "SUBSTRING", "SUBSTR", "TRIM", "LENGTH", "ROUND", "ABS", "NOW", "DATE", "EXTRACT", "IF", "IIF", "CASE",
    "EXISTS", "ANY", "ALL", "SOME",
];

/// The words that are no table: those of the language that a hole leaves in the place of a name, and those of prose.
// port: src/extractors/plugins/shared/sql-string-sources.ts#NOT_A_TABLE@b78375470ce9
#[rustfmt::skip]
const NOT_A_TABLE: [&str; 34] = [
    "WHERE", "SET", "VALUES", "SELECT", "ORDER", "GROUP", "ON", "AS", "AND", "OR", "IF", "NOT", "EXISTS", "INTO", "TABLE", "ADD", "ALTER",
    "DROP", "COLUMN", "MODIFY", "RENAME", "LATERAL", "AUTO_INCREMENT", "DUAL", "A", "AN", "THE", "ALL", "ANY", "YOUR", "THIS", "THESE",
    "ONE", "EACH",
];

#[cfg(test)]
mod tests {
    use super::*;

    /// Each access as its verb and its name, `~` before a routine and `+` before what is read beside.
    fn read(text: &str) -> Vec<String> {
        let sign = |is: bool, sign| if is { sign } else { "" };
        accesses(text).iter().map(|access| format!("{}{}{} {}", sign(access.joined, "+"), sign(access.routine, "~"), access.verb, access.name)).collect()
    }

    #[test]
    fn a_statement_is_about_one_table() {
        for (text, access) in [
            ("SELECT * FROM clubs WHERE id = 1", "SELECT clubs"),
            ("select name from \"public\".\"Players\"", "SELECT Players"),
            ("SELECT o FROM Order o", "SELECT Order"),
            ("INSERT OR REPLACE INTO matches VALUES (1)", "INSERT INTO matches"),
            ("INSERT IGNORE INTO matches VALUES (1)", "INSERT INTO matches"),
            ("UPDATE LOW_PRIORITY league.clubs SET a = 1", "UPDATE league.clubs"),
            ("DELETE FROM [dbo].[cards]", "DELETE FROM cards"),
            ("DELETE TOP (5) c FROM cards c", "DELETE FROM cards"),
            ("DELETE cards FROM cards", "DELETE FROM cards"),
            ("REPLACE INTO kits VALUES (1)", "REPLACE INTO kits"),
            ("TRUNCATE  TABLE goals", "TRUNCATE TABLE goals"),
            ("CREATE TABLE IF NOT EXISTS stadiums (id int)", "CREATE TABLE stadiums"),
            ("ALTER TABLE stadiums ADD roof int", "ALTER TABLE stadiums"),
            ("UPDATE c SET a = 1 FROM clubs c", "UPDATE clubs"),
            ("INSERT OVERWRITE TABLE goals_daily VALUES (1)", "INSERT INTO goals_daily"),
            ("SELECT * FROM \u{e9}quipe", "SELECT \u{e9}quipe"),
        ] {
            assert_eq!(read(text).first().map(String::as_str), Some(access), "{text}");
            assert!(opens_statement(text), "{text}");
        }
    }

    #[test]
    fn what_is_no_table_is_left_out() {
        for text in [
            "Select a player from the list",
            "Update available for download",
            "Delete item from cart",
            "SELECT 1 FROM dual",
            "SELECT * FROM pg_catalog.pg_class",
            "SELECT * FROM information_schema.`TABLES`",
            "SELECT * FROM flyway_schema_history",
            "SELECT * FROM ${table}",
            "SELECT * FROM league.",
            "SELECT * FROM %s_old",
            "SELECT EXTRACT(YEAR FROM born)",
            "SELECT 'moved from Lyon'",
            "Execute command",
            "",
        ] {
            assert_eq!(read(text), [""; 0], "{text}");
        }
    }

    #[test]
    fn what_is_read_beside_it_follows() {
        for (text, all) in [
            ("SELECT * FROM clubs c JOIN players p ON p.club = c.id, coaches k WHERE 1", "SELECT clubs, +SELECT players, +SELECT coaches"),
            ("SELECT * FROM clubs c JOIN players p ON p.x = f(c.id, 2) ORDER BY 1, 2", "SELECT clubs, +SELECT players"),
            ("SELECT * FROM clubs c, players AS p, f(1), kits WHERE 1", "SELECT clubs, +SELECT players, +~EXEC f"),
            ("SELECT c FROM Club c JOIN c.players p", "SELECT Club"),
            ("SELECT (SELECT max(g) FROM goals) FROM clubs", "SELECT clubs, +SELECT goals"),
            ("INSERT INTO table_day SELECT * FROM matches", "INSERT INTO table_day, +SELECT matches"),
            ("INSERT OVERWRITE TABLE ${day} SELECT * FROM matches", "SELECT matches"),
            ("DELETE FROM cards USING players", "DELETE FROM cards, +SELECT players"),
            ("MERGE INTO clubs USING transfers ON 1 = 1", "MERGE INTO clubs, +SELECT transfers"),
            ("SELECT * FROM season_table(1) JOIN clubs USING (id)", "~EXEC season_table, +SELECT clubs"),
            ("WITH top AS (SELECT * FROM goals) SELECT * FROM top JOIN clubs", "SELECT goals, +SELECT clubs"),
            ("WITH top AS (SELECT * FROM goals) UPDATE clubs SET a = 1 FROM top", "UPDATE clubs, +SELECT goals"),
            ("SELECT 1 FROM cards WHERE x IS DISTINCT FROM kits", "SELECT cards"),
            ("SELECT * FROM (SELECT * FROM clubs c JOIN kits k ON k.club = c.id) s, shirts WHERE 1", "SELECT clubs, +SELECT kits"),
            ("SELECT * FROM clubs--no JOIN kits", "SELECT clubs"),
            ("SELECT * FROM clubs a JOIN Clubs b ON 1 = 1", "SELECT clubs"),
            ("DELETE a FROM clubs a JOIN kits a ON 1 = 1", "DELETE FROM kits, +SELECT clubs"),
        ] {
            assert_eq!(read(text).join(", "), all, "{text}");
        }
    }

    #[test]
    fn a_routine_is_run() {
        for (text, name) in [
            ("EXECUTE PROCEDURE close_season(1)", "close_season"),
            ("{call sign_player(?)}", "sign_player"),
            ("EXEC dbo.usp_SignPlayer @id = 1", "dbo.usp_SignPlayer"),
            ("EXEC @r = [dbo].[sign]", "sign"),
            ("EXEC sign @id", "sign"),
        ] {
            assert_eq!(read(text), [format!("~EXEC {name}")], "{text}");
            assert!(opens_statement(text), "{text}");
        }
        assert_eq!(read("CALL count(1)"), [""; 0]);
    }

    #[test]
    fn a_text_has_several_statements() {
        assert_eq!(read("DELETE FROM cards; -- FROM kits\nDELETE FROM cards; INSERT INTO kits VALUES ('a;b')"), ["DELETE FROM cards", "INSERT INTO kits"]);
        let all = |text| statements(text).join("|");
        assert_eq!(all("a; b"), "a| b");
        assert_eq!(all("a -- b\nc--1 d(1)--2 --e\\nf"), "a  \nc--1 d(1)--2  \\nf");
        assert_eq!(all("a /* ; */ b /* ;"), "a   b  ");
        assert_eq!(all("'it''s; \\'; ' ; [a;b] \"c;\" `d;"), "'it''s; \\'; ' | [a;b] \"c;\" `d|");
        assert_eq!(all("it's; '"), "it's; '");
        assert_eq!(all("'\\"), "'\\");
    }

    #[test]
    fn a_statement_can_open_with_a_table_of_its_own() {
        assert!(opens_statement("WITH top AS ("));
        assert!(!opens_statement("with top players"));
    }

    #[test]
    fn a_record_says_what_is_done_to_the_table() {
        let record = |text| {
            let record = accesses(text).remove(0).record(3);
            (record.access, record.entity.is_some(), record.routine, record.line)
        };
        assert_eq!(record("SELECT * FROM clubs"), (Some("read"), true, false, 3));
        assert_eq!(record("TRUNCATE TABLE clubs"), (Some("write"), true, false, 3));
        assert_eq!(record("DROP TABLE clubs"), (None, true, false, 3));
        assert_eq!(record("CALL sign_player(1)"), (None, false, true, 3));
    }
}
