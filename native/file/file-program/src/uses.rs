//! The fields that a function reads and writes, as they are told of it (`fieldReads`, `fieldWrites`).

use std::borrow::Cow;

use model::{is_word_byte, trim_start};

use crate::function::FieldUse;

/// How many of them are told of one function.
// port: src/extractors/plugins/shared/member-effects-kit.ts#MAX_FACTS@379517d52833
const MAX_FACTS: usize = 40;

/// What one function reads and writes, each once.
#[derive(Default)]
pub struct Uses<'t> {
    pub reads: Vec<FieldUse<'t>>,
    pub writes: Vec<FieldUse<'t>>,
}

/// `club.goals`, `this.club.goals`: a name and what follows it.
struct Path<'t> {
    head: &'t str,
    is_this: bool,
    member: &'t str,
    is_read: bool,
    /// The member of the member, where that is read.
    second: Option<&'t str>,
}

fn is_name_byte(byte: u8) -> bool {
    is_word_byte(byte) || byte == b'$'
}

fn name_at(code: &str, from: usize) -> Option<&str> {
    let rest = code.get(from..)?;
    let end = rest.bytes().position(|byte| !is_name_byte(byte)).unwrap_or(rest.len());
    (end > 0 && !rest.as_bytes()[0].is_ascii_digit()).then(|| &rest[..end])
}

impl<'t> Uses<'t> {
    fn read(&mut self, receiver: Cow<'t, str>, member: &'t str, line: u32) {
        let is_known = |known: &FieldUse| known.receiver == receiver && known.member == member;
        if self.reads.len() < MAX_FACTS && !self.reads.iter().any(is_known) {
            self.reads.push(FieldUse { member: member.into(), receiver, line, in_package: false });
        }
    }

    pub fn write(&mut self, receiver: Cow<'t, str>, member: &'t str, line: u32, in_package: bool) {
        let is_known = |known: &FieldUse| known.line == line && known.receiver == receiver && known.member == member;
        if self.writes.len() < MAX_FACTS && !self.writes.iter().any(is_known) {
            self.writes.push(FieldUse { member: member.into(), receiver, line, in_package });
        }
    }

    /// Reads a line whose strings are blanked. `is_own` says of a name whether the object of the method has it there, and
    /// `is_typed` whether its type is known. What an assignment stores in is not read by it.
    ///
    // port: src/extractors/plugins/shared/member-effects-kit.ts#addRegexReads@f105c8411e62
    pub fn read_line(&mut self, code: &'t str, line: u32, is_own: impl Fn(&str) -> bool, is_typed: impl Fn(&str) -> bool) {
        let bytes = code.as_bytes();
        let mut paths = Vec::new();
        let mut from = 0;
        while let Some(dot) = code[from..].find('.').map(|dot| from + dot) {
            let start = bytes[from..dot].iter().rposition(|byte| !is_name_byte(*byte)).map_or(from, |before| from + before + 1);
            from = dot + 1;
            let Some(head) = name_at(code, start).filter(|_| start == 0 || !matches!(bytes[start - 1], b'.' | b'@')) else { continue };
            let Some(member) = name_at(code, dot + 1) else { continue };
            from += member.len();
            let is_this = is_own(head);
            let second = if is_this && bytes.get(from) == Some(&b'.') { name_at(code, from + 1) } else { None };
            let second = second.filter(|second| is_read(&code[from + 1 + second.len()..]));
            paths.push(Path { head, is_this, member, is_read: is_read(&code[from..]), second });
        }
        for path in paths.iter().filter(|path| path.is_this && path.is_read) {
            self.read("this".into(), path.member, line);
        }
        for path in &paths {
            path.second.into_iter().for_each(|second| self.read(["this.", path.member].concat().into(), second, line));
        }
        for path in paths.iter().filter(|path| !path.is_this && path.is_read && !matches!(path.head, "this" | "self")) {
            if path.head.starts_with(|c: char| c.is_ascii_lowercase() || matches!(c, '_' | '$')) && is_typed(path.head) {
                self.read(path.head.into(), path.member, line);
            }
        }
    }
}

/// Whether a path that `rest` stands behind is read: it is not called (Rust's `::<Kit>(` calls as well), and nothing is stored in it.
fn is_read(rest: &str) -> bool {
    let rest = trim_start(rest);
    !rest.starts_with('(') && !rest.starts_with("::<") && !rest.strip_prefix('=').is_some_and(|rest| !rest.starts_with(['=', '~']))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn told(uses: &[FieldUse]) -> Vec<String> {
        uses.iter().map(|of| format!("{}.{}:{}", of.receiver, of.member, of.line)).collect()
    }

    #[test]
    fn a_field_that_is_read_is_told_once() {
        let mut uses = Uses::default();
        let typed = |name: &str| matches!(name, "club" | "self" | "this");
        let own = |name: &str| matches!(name, "this" | "l");
        uses.read_line("if club.goals > l.points && this.name == l.club.name { club.Kick(); club.goals = car.speed }", 4, own, typed);
        uses.read_line("club.name += x.club.city; l.a.b = 1; l.c.d () ; @club.no; self.no; club.goals; club.a =~ 1", 5, own, typed);
        let all = ["this.points:4", "this.name:4", "this.club:4", "this.club.name:4", "club.goals:4", "this.a:5", "this.c:5", "club.name:5", "club.a:5"];
        assert_eq!(told(&uses.reads), all);
        // A method that is called with its types.
        let mut uses = Uses::default();
        uses.read_line("l.pick::<8>(1); l.bag.sort::<Kit>(); club.name::<Kit>(club.goals)", 7, own, typed);
        assert_eq!(told(&uses.reads), ["this.bag:7", "club.goals:7"]);
        // A name that another language has for its own object is no name of a value.
        let mut uses = Uses::default();
        uses.read_line("self.goals + this.points + club.name", 6, |name| name == "self", typed);
        assert_eq!(told(&uses.reads), ["this.goals:6", "club.name:6"]);
    }

    #[test]
    fn a_field_that_is_written_is_told_for_each_line() {
        let mut uses = Uses::default();
        for line in 0..50 {
            uses.write("this".into(), "goals", line / 2, false);
        }
        assert_eq!((uses.writes.len(), uses.writes[24].line), (25, 24));
        (0..50).for_each(|line| uses.write("club".into(), "goals", line, true));
        assert_eq!(uses.writes.len(), 40);
    }
}
