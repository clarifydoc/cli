//! `replace`, `split` and the global `match`, with JavaScript's results.

use crate::pattern::{JsRegex, Match};
use crate::text::Text;

/// Every match from the start, each search from the end of the match before it, one position further after an empty one.
pub struct Matches<'r, 't> {
    re: &'r JsRegex,
    text: Text<'t>,
    next: usize,
}

impl<'t> Iterator for Matches<'_, 't> {
    type Item = Match<'t>;

    fn next(&mut self) -> Option<Match<'t>> {
        let found = self.re.exec(self.text, self.next)?;
        self.next = if found.is_empty() { self.text.step(found.end()) } else { found.end() };
        Some(found)
    }
}

impl JsRegex {
    /// `text.matchAll(re)`, and the matches of `text.match(re)` with `g`.
    pub fn match_all<'r, 't>(&'r self, text: impl Into<Text<'t>>) -> Matches<'r, 't> {
        Matches { re: self, text: text.into(), next: 0 }
    }

    /// `text.replace(re, replacement)`: every match with the `g` flag, the first one without it. `$&`, `$1`, `$<name>`,
    /// `` $` ``, `$'` and `$$` in the replacement are read as JavaScript reads them.
    pub fn replace<'t>(&self, text: impl Into<Text<'t>>, replacement: &str) -> String {
        if !replacement.contains('$') {
            return self.replace_into(text.into(), |_, out| out.push_str(replacement));
        }
        self.replace_into(text.into(), |found, out| self.expand(found, replacement, out))
    }

    /// `text.replace(re, (…) => …)`: `replacement` gets each match and its text goes in as it is.
    pub fn replace_with<'t, S: AsRef<str>>(&self, text: impl Into<Text<'t>>, mut replacement: impl FnMut(&Match<'t>) -> S) -> String {
        self.replace_into(text.into(), |found, out| out.push_str(replacement(found).as_ref()))
    }

    fn replace_into<'t>(&self, text: Text<'t>, mut write: impl FnMut(&Match<'t>, &mut String)) -> String {
        let source = text.as_str();
        let mut out = String::with_capacity(source.len());
        let mut kept = 0;
        for found in self.match_all(text).take(if self.is_global() { usize::MAX } else { 1 }) {
            out.push_str(&source[kept..found.start()]);
            write(&found, &mut out);
            kept = found.end();
        }
        out.push_str(&source[kept..]);
        out
    }

    /// Writes a replacement text for one match. A `$` that begins none of the forms stays, and so does the number of a
    /// group the pattern does not have; a group that took no part gives nothing.
    fn expand(&self, found: &Match, replacement: &str, out: &mut String) {
        let mut rest = replacement;
        while let Some(at) = rest.find('$') {
            out.push_str(&rest[..at]);
            let form = &rest[at + 1..];
            let digit = |i: usize| form.as_bytes().get(i).filter(|b| b.is_ascii_digit()).map(|b| usize::from(b - b'0'));
            let used = match form.as_bytes().first() {
                Some(b'$') => {
                    out.push('$');
                    1
                }
                Some(b'&') => {
                    out.push_str(found.as_str());
                    1
                }
                Some(b'`') => {
                    out.push_str(&found.text()[..found.start()]);
                    1
                }
                Some(b'\'') => {
                    out.push_str(&found.text()[found.end()..]);
                    1
                }
                Some(b'0'..=b'9') => {
                    let one = digit(0).unwrap_or(0);
                    let two = digit(1).map(|d| one * 10 + d);
                    let groups = self.group_count();
                    let (group, used) = match two {
                        Some(n) if (1..=groups).contains(&n) => (n, 2),
                        _ if (1..=groups).contains(&one) => (one, 1),
                        _ => (0, 0),
                    };
                    if group > 0 {
                        out.push_str(found.get(group).unwrap_or(""));
                    } else {
                        out.push('$');
                    }
                    used
                }
                Some(b'<') if self.has_names() => match form.find('>') {
                    Some(end) => {
                        out.push_str(found.name(self, &form[1..end]).unwrap_or(""));
                        end + 1
                    }
                    None => {
                        out.push('$');
                        0
                    }
                },
                _ => {
                    out.push('$');
                    0
                }
            };
            rest = &form[used..];
        }
        out.push_str(rest);
    }

    /// `text.split(re, limit)`: the pieces between the matches, each match's groups after the piece before it (None for
    /// one that took no part). An empty match at the end of the piece before it splits nothing. `split` looks for its
    /// matches everywhere, also with the `y` flag.
    pub fn split<'t>(&self, text: impl Into<Text<'t>>, limit: Option<usize>) -> Vec<Option<&'t str>> {
        let text = text.into();
        let source = text.as_str();
        let limit = limit.unwrap_or(usize::MAX);
        let mut out = Vec::new();
        if limit == 0 {
            return out;
        }
        if source.is_empty() {
            if self.search(text, 0).is_none() {
                out.push(Some(source));
            }
            return out;
        }
        let (mut piece, mut from) = (0, 0);
        while from < source.len() {
            let Some(found) = self.search(text, from) else { break };
            if found.start() >= source.len() {
                break;
            }
            if found.end() == piece {
                from = text.step(from);
                continue;
            }
            out.push(Some(&source[piece..found.start()]));
            if out.len() == limit {
                return out;
            }
            for group in 1..=found.group_count() {
                out.push(found.get(group));
                if out.len() == limit {
                    return out;
                }
            }
            piece = found.end();
            from = piece;
        }
        out.push(Some(&source[piece..]));
        out
    }
}
