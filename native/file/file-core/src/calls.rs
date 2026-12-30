//! The calls of a function's body.

use std::borrow::Cow;

use lookup::LookupSet;
use model::is_word_byte;

use crate::code::Blanked;
use crate::facts::{Call, Reaches};
use crate::lines::Line;
use crate::spec::CallPattern;

/// Words of a program that a name before a `(` is not a call of, in any case.
// port: src/extractors/plugins/shared/regex-base.ts#CONTROL_FLOW_KEYWORDS@f19a517c5db8
// port: src/extractors/plugins/shared/regex-base.ts#isControlFlowKeyword@6000176d08dc
pub fn is_keyword(name: &str) -> bool {
    const LONGEST: usize = 12;
    let mut small = [0; LONGEST];
    let Some(small) = small.get_mut(..name.len()) else { return false };
    small.copy_from_slice(name.as_bytes());
    small.make_ascii_lowercase();
    is_small_keyword(small)
}

/// The same for a language that writes each of its words in one way: another way is a name.
pub fn is_keyword_as_written(name: &str) -> bool {
    is_small_keyword(name.as_bytes())
}

fn is_small_keyword(name: &[u8]) -> bool {
    matches!(
        name,
        b"if"
            | b"else"
            | b"elseif"
            | b"elsif"
            | b"elif"
            | b"for"
            | b"foreach"
            | b"while"
            | b"do"
            | b"switch"
            | b"case"
            | b"when"
            | b"unless"
            | b"until"
            | b"try"
            | b"catch"
            | b"finally"
            | b"return"
            | b"throw"
            | b"sizeof"
            | b"typeof"
            | b"goto"
            | b"with"
            | b"using"
            | b"synchronized"
            | b"await"
            | b"yield"
            | b"defer"
            | b"and"
            | b"or"
            | b"not"
            | b"function"
    )
}

/// Names that every library has: a call of one says nothing, unless its receiver is a type.
// port: src/extractors/plugins/shared/regex-base.ts#CALL_NOISE@63b37241f0e1
pub fn is_noise(leaf: &str) -> bool {
    matches!(
        leaf,
        "len"
            | "print"
            | "println"
            | "printf"
            | "sprintf"
            | "format"
            | "write"
            | "writeln"
            | "append"
            | "make"
            | "new"
            | "delete"
            | "close"
            | "open"
            | "push"
            | "pop"
            | "map"
            | "filter"
            | "each"
            | "select"
            | "reject"
            | "collect"
            | "to_s"
            | "to_i"
            | "to_f"
            | "to_h"
            | "to_a"
            | "to_json"
            | "puts"
            | "p"
            | "raise"
            | "require"
            | "include"
            | "extend"
            | "isset"
            | "empty"
            | "unset"
            | "echo"
            | "var_dump"
            | "die"
            | "exit"
            | "nil?"
            | "empty?"
            | "present?"
            | "blank?"
            | "String"
            | "Int"
            | "Float"
            | "Bool"
            | "Array"
            | "Dict"
            | "Set"
            | "Ok"
            | "Err"
            | "Some"
            | "None"
            | "vec"
            | "Box"
            | "Arc"
            | "Rc"
    )
}

/// The type that a call of a member names before the point, where what stands there is spelled as one: `Kit` of `Kit.map`,
/// and nothing of `KIT.map` or `kit.map`.
///
// port: src/extractors/shared/type-parser.ts#ABSENT_TYPES@bf6a80deec62
// port: src/core/typed-receivers.ts#classReceiver@17466d725100
fn type_receiver(name: &str) -> Option<&str> {
    let (head, leaf) = name.split_once('.')?;
    (is_type_shaped(head) && !leaf.contains('.') && !matches!(head, "None" | "NoneType")).then_some(head)
}

/// Whether a name is spelled as a type is: it begins with a capital and has a small letter.
///
// port: src/core/typed-receivers.ts#TYPE_SHAPED@8688e6605a10
pub fn is_type_shaped(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_uppercase()) && name.bytes().all(is_word_byte) && name.bytes().any(|b| b.is_ascii_lowercase())
}

/// The calls of one body, each name once: where it stands first.
#[derive(Default)]
pub struct Calls<'t> {
    list: Vec<Taken<'t>>,
    seen: Seen<'t>,
}

struct Taken<'t> {
    call: Call<'t>,
    /// It is one of a member whose name says nothing. What stands before that name can still say that it is one of the
    /// project, and until that is asked it does not count.
    is_held: bool,
}

impl<'t> Calls<'t> {
    /// Takes the call of a name that is a new one. `is_noise`: its last part is a name that says nothing of a project.
    // port: src/extractors/shared/call-graph.ts#holdNoiseCall@dc861765ee99
    pub fn take(&mut self, name: impl Into<Cow<'t, str>>, (line, column): (u32, u32), is_noise: bool) {
        let name = name.into();
        if self.seen.insert(&name) && (!is_noise || name.contains('.')) {
            self.list.push(Taken { call: Call { name, line, column, reaches: Reaches::Internal }, is_held: is_noise });
        }
    }

    /// Whether there is none but those that are held.
    pub fn is_empty(&self) -> bool {
        self.iter().next().is_none()
    }

    pub fn iter(&self) -> impl Iterator<Item = &Call<'t>> {
        self.list.iter().filter(|taken| !taken.is_held).map(|taken| &taken.call)
    }

    pub fn iter_mut(&mut self) -> impl Iterator<Item = &mut Call<'t>> {
        self.list.iter_mut().filter(|taken| !taken.is_held).map(|taken| &mut taken.call)
    }

    pub fn retain(&mut self, mut keeps: impl FnMut(&Call<'t>) -> bool) {
        self.list.retain(|taken| keeps(&taken.call));
    }

    /// Those that are held and called on a type count from now on, each where it stands. The others go.
    ///
    // port: src/core/typed-receivers.ts#restoreTypedReceiverCalls@82f2765a73c6
    // port: src/extractors/shared/call-graph.ts#restoreHeldCalls@79660cd37d2c
    pub fn restore(&mut self) {
        self.list.retain(|taken| !taken.is_held || type_receiver(&taken.call.name).is_some());
        self.list.iter_mut().for_each(|taken| taken.is_held = false);
    }
}

/// The calls of a body that is read line by line.
#[derive(Default)]
pub struct LineCalls<'t> {
    calls: Calls<'t>,
    row: u32,
    column: u32,
}

impl<'t> LineCalls<'t> {
    /// Reads a line of the body, or what a declaration line has of it from `from` on. `row` counts from 0.
    pub fn read(&mut self, patterns: &[CallPattern], line: &Line<'t>, (row, from): (usize, usize), blanked: &mut Blanked) {
        let part = if from == 0 { *line } else { Line::new(&line.text[from..]) };
        if !patterns.iter().any(|pattern| (pattern.may_be_in)(&part)) {
            return;
        }
        self.row = row as u32 + 1;
        self.column = line.column(from) as u32;
        let code = blanked.line(&part);
        for pattern in patterns {
            if (pattern.may_be_in)(&part) {
                (pattern.read)(&part, code, self);
            }
        }
    }

    /// Takes a call: its name, the last part of it, and where in the line it stands.
    ///
    // port: src/extractors/plugins/shared/regex-base.ts#callRecorder@44ad97d17b2f
    pub fn add(&mut self, line: &Line, name: impl Into<Cow<'t, str>>, leaf: &str, at: usize) {
        let name = name.into();
        if !name.is_empty() && (name.contains('.') || !is_keyword(leaf)) {
            self.calls.take(name, (self.row, self.column + line.column(at) as u32), is_noise(leaf));
        }
    }

    /// Whether a call was found that a name of every library does not hide.
    pub fn is_empty(&self) -> bool {
        self.calls.is_empty()
    }

    /// The calls, with those held back whose receiver is a type.
    pub fn finish(mut self) -> Calls<'t> {
        self.calls.restore();
        self.calls
    }
}

/// The names that were taken: a list while they are few, as they are in most bodies.
#[derive(Default)]
struct Seen<'t> {
    few: Vec<Cow<'t, str>>,
    many: LookupSet<Cow<'t, str>>,
}

impl<'t> Seen<'t> {
    const FEW: usize = 16;

    /// Whether the name is a new one.
    #[expect(clippy::ptr_arg, reason = "a borrowed name stays borrowed in the set")]
    fn insert(&mut self, name: &Cow<'t, str>) -> bool {
        if self.few.contains(name) || (self.few.len() == Self::FEW && self.many.contains(name)) {
            return false;
        }
        if self.few.len() < Self::FEW {
            self.few.push(name.clone());
        } else {
            self.many.insert(name.clone());
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pieces::each_text;

    fn names(calls: &Calls) -> Vec<String> {
        calls.iter().map(|call| call.name.to_string()).collect()
    }

    #[test]
    fn a_name_is_taken_once_and_a_keyword_never() {
        let mut calls = LineCalls::default();
        let line = Line::new("é kit");
        for (name, at) in [("kit", 3), ("If", 0), ("club.if", 0), ("kit", 0), ("", 0), ("SYNCHRONIZED", 0), ("synchronizedly", 0)] {
            calls.add(&line, name, name.rsplit('.').next().unwrap(), at);
        }
        let calls = calls.finish();
        assert_eq!(calls.iter().next().unwrap().column, 2);
        assert_eq!(names(&calls), ["kit", "club.if", "synchronizedly"]);
    }

    #[test]
    fn a_keyword_of_a_strict_language_is_written_small() {
        assert!(is_keyword("Defer") && is_keyword_as_written("defer") && !is_keyword_as_written("Defer") && !is_keyword_as_written("deferred"));
    }

    #[test]
    fn a_name_of_every_library_counts_on_a_type() {
        let mut calls = LineCalls::default();
        let line = Line::new("");
        for name in ["map", "Kit.map", "goal", "Kit.each", "kit.map", "KIT.map", "None.map", "Ki-t.map", "Club.kit.map"] {
            calls.add(&line, name, name.rsplit('.').next().unwrap(), 0);
        }
        assert_eq!(names(&calls.calls), ["goal"]);
        assert_eq!(names(&calls.finish()), ["Kit.map", "goal", "Kit.each"]);

        let mut held = LineCalls::default();
        held.add(&line, "Kit.map", "map", 0);
        assert!(held.is_empty() && !held.finish().is_empty());
    }

    #[test]
    fn many_names_are_told_apart_too() {
        let mut calls = LineCalls::default();
        for name in (0..100).chain(0..100) {
            calls.add(&Line::new(""), format!("goal{name}"), "goal", 0);
        }
        assert_eq!(calls.finish().iter().count(), 100);
    }

    #[test]
    fn a_type_is_spelled_as_the_pattern_says() {
        const PIECES: [&str; 8] = ["K", "it", "_", "9", "-", "é", "T", "a"];
        let pattern = js_regex::js_regex!(r"^[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*$");
        each_text(&PIECES, 5, |code| {
            assert_eq!(is_type_shaped(code), pattern.test(code), "{code:?}");
        });
    }
}
