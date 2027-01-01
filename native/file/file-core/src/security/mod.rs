//! What the text of a file holds that it should not: a credential, a query put together from text, a call of `eval`; and
//! the notes of work left to do.
//!
//! `rules.rs` holds the rules, in the order in which their findings are listed. A rule that reads line by line reads only
//! the lines with a mark of it ([`Marks`]). A language adds rules and words of its own in a [`Search`], and there says too
//! what of its text is no code and what is found in all lines at once. A text with its strings blanked is not here: no
//! language that is read so far has one.

mod constant;
mod placeholder;
mod private_key;
mod rules;
mod snippet;
mod suppression;
#[cfg(test)]
mod tests;

use std::borrow::Cow;
use std::cell::OnceCell;

use js_regex::{js_regex, Match};
use model::{cut_text, trim, trim_end, trim_start, SecurityCategory, SecuritySeverity};

use crate::flags::Flags;
use crate::marks::{Mark, Marks};
use crate::source::Source;
pub use constant::is_secret_constant;
pub use rules::{Holds, Judgement, Reads, Rule, Search, CREDENTIAL_CONTEXT};

/// A finding in a file; the file is the caller's to name.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Finding {
    pub category: SecurityCategory,
    pub severity: SecuritySeverity,
    pub message: Cow<'static, str>,
    /// From 1.
    pub line: usize,
    pub snippet: String,
    pub cwe: Option<&'static str>,
    /// The lines that a value from a request goes over on its way there, and what happens on each. Of a pattern: none.
    pub flow: Vec<(u32, String)>,
}

/// What is known of the values that come from a request: the calls that they reach, and those that a check stands before.
#[derive(Debug, Default)]
pub struct Tainted {
    pub findings: Vec<Finding>,
    /// The line and the kind of each call that such a check clears.
    pub cleared: Vec<(usize, SecurityCategory)>,
}

/// Puts the findings of a flow in the place of those of a pattern that they cover. A finding that a comment silences does
/// not come back as that of the pattern.
// port: src/core/taint-findings.ts#mergeTaint@4a5a72363443
pub fn merge(findings: &mut Vec<Finding>, tainted: Tainted, lines: &[&str]) {
    let Tainted { findings: followed, cleared } = tainted;
    let is_covered = |one: &Finding| {
        let of = (one.line, one.category);
        cleared.contains(&of) || followed.iter().any(|next| (next.line, next.category) == of)
    };
    findings.retain(|one| !is_covered(one));
    let line = |row: Option<usize>| row.and_then(|row| lines.get(row)).copied().unwrap_or_default();
    let is_silenced = |one: &Finding| suppression::is_suppressed(one.category, line(one.line.checked_sub(1)), line(one.line.checked_sub(2)));
    findings.extend(followed.into_iter().filter(|one| !is_silenced(one)));
}

/// So much of a line is quoted, in UTF-16 units.
const SNIPPET: usize = 100;

/// The findings of the text of the file at `path`. In test code only the notes count and the rules that say so.
// port: src/core/security-scanner.ts#scanSecurity@8835c87e6a6c
pub fn scan(source: &Source, marks: &Marks, flags: &Flags, search: &Search, path: &str, in_test: bool) -> Vec<Finding> {
    let mut findings = Vec::new();
    if flags.minified {
        return findings;
    }
    let scan = Scan { source, search, literals: OnceCell::new(), bound: OnceCell::new() };
    for rule in search.rules.iter().filter(|rule| (rule.in_tests || !in_test) && marks.has(rule.mark) && rule.files.is_none_or(|is_for| is_for(path))) {
        match rule.reads {
            Reads::Text => {
                if (rule.can_match)(source.text().as_str()) {
                    findings.extend(scan.across_lines(rule));
                }
            }
            Reads::Lines => findings.extend(marked_rows(source, marks, rule.mark).filter_map(|row| {
                let found = scan.first_unbound(rule, row, first_counted(source.all_lines(), rule, row)?)?;
                scan.judge(rule, row, found.0, found.1)
            })),
        }
    }
    findings.extend(search.whole.and_then(|whole| whole(source.all_lines())));
    findings.extend(notes(source, marks));
    findings
}

/// A text, and what is read of all of it where a match asks for it.
struct Scan<'s, 't> {
    source: &'s Source<'t>,
    search: &'s Search,
    literals: OnceCell<Holds>,
    bound: OnceCell<Holds>,
}

/// The rows of a text that have the mark, from 0.
fn marked_rows<'s>(source: &'s Source, marks: &'s Marks, mark: Mark) -> impl Iterator<Item = usize> + 's {
    let mut last = None;
    marks.places(mark).map(|at| source.row_at(at)).filter(move |row| last.replace(*row) != Some(*row))
}

/// The first match of a rule in a line that no word takes away.
fn first_counted<'s>(lines: &[&'s str], rule: &Rule, row: usize) -> Option<Match<'s>> {
    let line = lines[row];
    if !(rule.can_match)(line) {
        return None;
    }
    let mut found = (rule.pattern)().exec(line, 0)?;
    while rule.not_behind.is_some_and(|word| word().test(code_before(lines, row, found.start()))) {
        found = (rule.pattern)().exec(line, found.start() + 1)?;
    }
    Some(found)
}

/// The code before a column of a line, in bytes, without the white space that it ends with. Before the first word of a
/// line that is the last line above it that is not blank, or nothing where that one ends in a comment.
// port: src/core/security-scanner.ts#codeBefore@b9a625b5eb82
fn code_before<'s>(lines: &[&'s str], row: usize, column: usize) -> &'s str {
    let own = trim_end(&lines[row][..column]);
    if !own.is_empty() {
        return own;
    }
    let above = lines[..row].iter().rev().map(|line| trim_end(line)).find(|line| !line.is_empty());
    above.filter(|line| !is_comment(line, line.len())).unwrap_or_default()
}

impl<'t> Scan<'_, 't> {
    /// Whether a column of a line is in what `read` finds of the text. The answer of a text is kept.
    fn is_in(&self, parts: &OnceCell<Holds>, read: Option<fn(&str) -> Holds>, row: usize, column: usize) -> bool {
        read.is_some_and(|read| parts.get_or_init(|| read(self.source.text().as_str()))(self.offset(row, column)))
    }

    /// The byte of the text that stands at a column of a line.
    fn offset(&self, row: usize, column: usize) -> usize {
        self.source.all_lines()[row].as_ptr() as usize + column - self.source.text().as_str().as_ptr() as usize
    }

    /// The first match of a line from this one on that does not end in a template that binds its values: where it begins,
    /// and its text. The search goes on one sign further, because the value of such a template can hold a query of its own.
    fn first_unbound(&self, rule: &Rule, row: usize, found: Match<'t>) -> Option<(usize, &'t str)> {
        let line = self.source.all_lines()[row];
        let (mut at, mut text) = (found.start(), found.as_str());
        while rule.interpolates && self.is_in(&self.bound, self.search.bound_templates, row, at + text.char_indices().next_back()?.0) {
            let from = at + text.chars().next()?.len_utf8();
            let found = (rule.pattern)().exec(&line[from..], 0)?;
            (at, text) = (from + found.start(), found.as_str());
        }
        Some((at, text))
    }

    /// The findings of a pattern that reads over the ends of lines, each on the line that it begins on.
    fn across_lines(&self, rule: &Rule) -> Vec<Finding> {
        let findings = (rule.pattern)().match_all(self.source.text()).filter_map(|found| {
            let row = self.source.row_at(found.start());
            self.judge(rule, row, found.start() - self.offset(row, 0), found.as_str())
        });
        findings.collect()
    }

    /// The finding of a match that begins at `column` of a line, in bytes, unless the line says that it is none: a comment,
    /// a suppression, a value read from a configuration, a placeholder.
    fn judge(&self, rule: &Rule, row: usize, column: usize, found: &str) -> Option<Finding> {
        let lines = self.source.all_lines();
        let line = lines[row];
        let secret = rule.category == SecurityCategory::HardcodedSecret;
        // A credential of a known form is leaked in a comment too.
        if !(rule.raw && secret) && is_comment(line, column) {
            return None;
        }
        if !rule.raw && self.is_in(&self.literals, self.search.literals, row, column) {
            return None;
        }
        if secret && (placeholder::is_placeholder(found) || placeholder::is_key_shaped(found)) {
            return None;
        }
        if secret && found.contains("PRIVATE KEY") && !private_key::body_follows(lines, row, column + found.len()) {
            return None;
        }
        let above = row.checked_sub(1).map_or("", |above| lines[above]);
        if suppression::is_suppressed(rule.category, line, above) || (secret && is_configured(line, column)) {
            return None;
        }
        let judged = rule.judge.and_then(|judge| judge(self.source.text().as_str(), self.offset(row, column))).unwrap_or_default();
        if judged.drop {
            return None;
        }
        Some(Finding {
            category: rule.category,
            severity: judged.severity.unwrap_or(rule.severity),
            message: judged.message.map_or(Cow::Borrowed(rule.message), Cow::Owned),
            line: row + 1,
            snippet: snippet::of(line, secret),
            cwe: rule.cwe.or_else(|| rules::weakness(rule.category)),
            flow: Vec::new(),
        })
    }
}

// port: src/core/security-scanner.ts#TRAILING_COMMENT_RE@8e6f92506d89
// port: src/core/security-scanner.ts#inComment@1a2babbe4ee7
fn is_comment(line: &str, column: usize) -> bool {
    let own = trim_start(line);
    ["//", "#", "*", "/*", "<!--"].iter().any(|opener| own.starts_with(opener)) || js_regex!(r"(?:^|\s)(?:\/\/|#(?=\s|$)|<!--)").test(&line[..column])
}

/// Whether a credential is read from the environment or a configuration, or its name is that of a key in a store.
fn is_configured(line: &str, column: usize) -> bool {
    let after = &line[column..];
    line.contains("process.env")
        || line.contains("os.environ")
        || after.contains("config.")
        || after.contains("settings.")
        || js_regex!(r"(?:^|[^\w])KEY_\w*\s*[=:]").test(line)
}

/// One finding for all the notes in comments: a word in a text is data.
// port: src/core/security-scanner.ts#TODO_IN_COMMENT_RE@182880660f86
fn notes(source: &Source, marks: &Marks) -> Option<Finding> {
    let commented = js_regex!(r"(?:\/\/|\/\*|(?:^|\s)#|<!--|(?:^|\s)--|^\s*\*|^\s*;|^\s*'|\(\*)[^\n]*?\b(?:TODO|FIXME|HACK|XXX)\b");
    let mut rows = marked_rows(source, marks, Mark::TODO).filter(|&row| commented.test(source.all_lines()[row]));
    let first = rows.next()?;
    Some(Finding {
        category: SecurityCategory::TodoFixme,
        severity: SecuritySeverity::Low,
        message: Cow::Owned(format!("{} TODO/FIXME comments found.", rows.count() + 1)),
        line: first + 1,
        snippet: cut_text(trim(source.all_lines()[first]), SNIPPET).to_string(),
        cwe: None,
        flow: Vec::new(),
    })
}
