//! How hard the body of a function is to follow, and how deep it nests: `src/core/control-flow-regex.ts`, which reads the
//! statements and blocks of a body from its lines.
//!
//! The TypeScript makes nodes of them, for a graph as well as for these two numbers. Here they are counted while they are
//! read. What only the graph shows is not here: labels, places, and the conditions that are turned round.
//!
//! A language with braces says in its [`Blocks`] what it has of its own. One whose blocks end with a word (`blockDelta`),
//! that reads another text than the one in the file (`sourceView`) or has other words for the arms of an `if` or a `try`
//! needs more of the TypeScript, which comes with the first of them.

mod expressions;
mod lines;
mod statements;

use file_core::is_logical_word;
use js_regex::js_regex;
use model::{is_space, is_word_byte, trim};

use crate::forms::{Forms, Lexicon};
use crate::program::Language;
use lines::{BodyLine, Views};
use statements::{guarded, handler, is_label, other, statement, Handler, Other};

pub use expressions::Role;
pub use statements::{BlockStatement, Kind, Tail};

/// How the statements of a language stand in its lines (`LanguageRegexControlFlowSpec`), where braces hold a block. Its
/// comments are those of its `Lexicon`.
#[derive(Debug, Clone, Copy)]
pub struct Blocks {
    /// Statements that it has beside those of all such languages, asked first.
    pub statements: &'static [BlockStatement],
    /// What a string begins and ends with. A backslash passes over the character behind it in each.
    pub quotes: &'static [u8],
    /// A character stands between apostrophes, and no string does.
    pub character_literals: bool,
    /// A string may have several lines.
    pub multiline_strings: bool,
    /// What its words do, where its constructs are expressions: its bodies are read word by word then, whatever its lines are.
    pub expressions: Option<fn(&str) -> Option<Role>>,
}

pub struct Metrics {
    pub cognitive: u32,
    pub nesting_depth: u32,
    /// The decisions of the cyclomatic number, where they are counted on the way.
    pub decisions: Option<u32>,
}

/// Blocks in blocks past this are not read.
// port: src/core/control-flow-regex.ts#MAX_DEPTH@6c736acfa408
const MAX_DEPTH: u32 = 40;
/// Nor are lines of a function past this.
// port: src/core/control-flow-regex.ts#MAX_LINES@156881cd3b53
const MAX_LINES: usize = 4000;
/// The body begins on one of the first lines.
const LONGEST_HEAD: usize = 12;

/// The measures of the function on these lines, from 1. None: it has no lines.
///
// port: src/core/control-flow-regex.ts#regexStructureMetrics@c7c8dbcf2107
// port: src/core/control-flow-regex.ts#buildRegexBody@09133035faf8
pub fn of<L: Language>(forms: &Forms, line: u32, end_line: u32) -> Option<Metrics> {
    let first = (line as usize).saturating_sub(1);
    let last = forms.count().min(end_line as usize);
    if last <= first {
        return None;
    }
    Some(measured(forms.rows(forms.text, first, last), &L::LEXICON, &L::BLOCKS, L::CONDITIONALS))
}

/// The measures of a function with this text.
fn measured(text: &str, lexicon: &Lexicon, blocks: &Blocks, conditionals: bool) -> Metrics {
    let views = Views::of(text, lexicon, blocks);
    if let Some(role) = blocks.expressions {
        return expressions::measured(views.code(), views.literals(), role);
    }
    let lines: Vec<_> = views.lines().take(MAX_LINES).collect();
    // The last place where a block opens at the level of the function: its head can open some itself.
    let start = (1..lines.len().min(LONGEST_HEAD + 1)).rev().find(|at| lines[at - 1].depth == 0 && lines[*at].depth > 0);
    let (first, count) = (lines[0], lines.len());
    let mut body = Body { lines, own: blocks.statements, conditionals, cognitive: 0, deepest: 0 };
    match (start, first.code.find('{')) {
        // All of it stands on one line.
        (None, Some(open)) => {
            let code = first.code;
            let close = code.rfind('}').filter(|close| *close > open).unwrap_or(open + 1);
            body.written_beside(&first, open + 1, &code[open + 1..close], 0);
        }
        _ => body.statements(start.unwrap_or(0), count, 0, 0),
    }
    Metrics { cognitive: body.cognitive, nesting_depth: body.deepest, decisions: None }
}

/// The body of a function while it is read.
struct Body<'v> {
    lines: Vec<BodyLine<'v>>,
    own: &'static [BlockStatement],
    conditionals: bool,
    cognitive: u32,
    deepest: u32,
}

/// The lines of a block, the last one not among them.
#[derive(Clone, Copy)]
struct Block {
    from: usize,
    end: usize,
}

impl<'v> Body<'v> {
    /// Something that breaks the way through the body, the harder to follow the deeper it stands.
    fn enter(&mut self, nesting: u32) {
        self.cognitive += 1 + nesting;
        self.deepest = self.deepest.max(nesting + 1);
    }

    /// A statement without a block, as the text whose operators count and as code.
    fn plain(&mut self, kind: Option<Kind>, counted: &str, code: &str, nesting: u32) {
        match kind {
            None | Some(Kind::Leave) => {
                self.cognitive += operators(counted);
                if self.conditionals {
                    (0..conditionals(code)).for_each(|_| self.enter(nesting));
                }
            }
            Some(Kind::Jump | Kind::Try) => {}
            Some(Kind::If | Kind::Loop | Kind::LoopBefore | Kind::Switch) => self.enter(nesting),
        }
    }

    /// Statements that stand on one line with what holds them. `at` is the place of `text` in the line's code.
    ///
    // port: src/core/control-flow-regex.ts#addInline@7eeff2944d1d
    fn written_beside(&mut self, line: &BodyLine<'v>, mut at: usize, text: &str, nesting: u32) {
        for part in text.split(';') {
            let code = trim(part);
            if !code.is_empty() {
                let kind = statement(code, self.own).map(|(kind, _)| kind);
                self.plain(kind, &line.counted[at..at + part.len()], code, nesting);
            }
            at += part.len() + 1;
        }
    }

    /// The statements on lines that stand `depth` blocks deep. Not each block makes what is in it harder to follow, so
    /// `nesting` is another number.
    ///
    // port: src/core/control-flow-regex.ts#parseRange@0a0bd7b602c1
    fn statements(&mut self, from: usize, to: usize, depth: u32, nesting: u32) {
        if depth > MAX_DEPTH {
            return;
        }
        let mut at = from;
        while at < to {
            let line = self.lines[at];
            if line.is_punctuation() {
                at += 1;
                continue;
            }
            let found = statement(trim(line.code), self.own);
            let kind = found.map(|(kind, _)| kind);
            let block = self.block(at, to);
            let is_jump = kind.is_some_and(Kind::is_jump);
            if block.end > at + 1 && opens_function(line.code) {
                if is_jump {
                    self.plain(kind, line.counted, line.code, nesting);
                }
                self.cognitive += operators(line.counted);
                self.statements(block.from, block.end, depth + 1, nesting + 1);
                at = block.end;
                continue;
            }
            at = match found {
                Some((kind, head)) if !kind.is_jump() => self.construct(at, to, kind, head, block, depth, nesting),
                // What stands in the block of any other line is not read.
                _ => {
                    self.plain(kind, line.counted, line.code, nesting);
                    block.end
                }
            };
        }
    }

    /// Reads a statement with its block and what belongs to it, and gives the line to go on from.
    ///
    // port: src/core/control-flow-regex.ts#emit@099e2645bfb3
    #[expect(clippy::too_many_arguments, reason = "the statement, its block and where both stand")]
    fn construct(&mut self, at: usize, to: usize, kind: Kind, head: Option<statements::Span>, block: Block, depth: u32, nesting: u32) -> usize {
        match kind {
            Kind::If => {
                self.enter(nesting);
                self.held(at, block, head, true, depth, nesting + 1);
                return self.others(block.end, to, depth, nesting);
            }
            Kind::Loop => {
                self.enter(nesting);
                self.held(at, block, head, true, depth, nesting + 1);
            }
            Kind::LoopBefore => {
                self.enter(nesting);
                let behind = js_regex!(r"\bwhile\s*\(([^)]*)\)").first_group(self.lines[block.end - 1].code);
                self.held(at, block, head, behind.is_none(), depth, nesting + 1);
                self.cognitive += behind.map_or(0, operators);
            }
            Kind::Switch => {
                self.enter(nesting);
                self.arms(block, depth, nesting + 1);
            }
            Kind::Try => {
                self.held(at, block, head, false, depth, nesting);
                return self.handlers(block.end, to, depth, nesting);
            }
            Kind::Leave | Kind::Jump => {}
        }
        block.end
    }

    /// What a statement holds: its block, or what stands behind its condition on the line. `counts` says whether the
    /// condition is counted.
    fn held(&mut self, at: usize, block: Block, head: Option<statements::Span>, counts: bool, depth: u32, nesting: u32) {
        let line = self.lines[at];
        let code = trim(line.code);
        let beside = if block.end == at + 1 { guarded(code) } else { None };
        // Of a part that is only known by its text the first place is taken.
        let place = |part: &str| line.lead() + code.find(part).unwrap_or(0);
        if counts {
            let head = match beside {
                Some((condition, _)) => Some((place(condition), place(condition) + condition.len())),
                None => head.map(|(from, to)| (line.lead() + from, line.lead() + to)),
            };
            self.cognitive += head.map_or(0, |(from, to)| operators(&line.counted[from..to]));
        }
        match beside {
            Some((_, guarded)) => self.written_beside(&line, place(guarded), guarded, nesting),
            None => self.statements(block.from, block.end, depth + 1, nesting),
        }
    }

    /// The other ways of an `if`, from the line of its last brace on: each adds one, however deep it stands.
    ///
    // port: src/core/control-flow-regex.ts#chainElse@644922c8b350
    fn others(&mut self, mut at: usize, to: usize, depth: u32, nesting: u32) -> usize {
        loop {
            let near = (at - 1..to.min(at + 1)).find_map(|row| Some((row, other(trim(self.lines[row].code))?)));
            let Some((row, way)) = near else { return at };
            let block = self.block(row, to);
            if block.end <= at && row < at {
                return at;
            }
            self.cognitive += 1;
            if let Other::If((from, to)) = way {
                let line = &self.lines[row];
                self.cognitive += operators(&line.counted[line.lead() + from..line.lead() + to]);
            }
            self.statements(block.from, block.end, depth + 1, nesting + 1);
            at = block.end;
            if way == Other::Else {
                return at;
            }
        }
    }

    /// What handles that something fails in a block, from the line of its last brace on.
    ///
    // port: src/core/control-flow-regex.ts#chainHandlers@7c6c93ce34f1
    fn handlers(&mut self, mut at: usize, to: usize, depth: u32, nesting: u32) -> usize {
        const MOST: usize = 8;
        for _ in 0..MOST {
            let near = (at - 1..to.min(at + 1)).find_map(|row| {
                let handler = handler(trim(self.lines[row].code))?;
                let block = self.block(row, to);
                (block.end > at || row >= at).then_some((handler, block))
            });
            let Some((handler, block)) = near else { break };
            let mut inside = nesting;
            if handler == Handler::Catch {
                self.enter(nesting);
                inside += 1;
            }
            self.statements(block.from, block.end, depth + 1, inside);
            at = block.end;
        }
        at
    }

    /// The arms of a switch: what stands between one label and the next.
    ///
    // port: src/core/control-flow-regex.ts#switchBody@abd655f3d8c9
    fn arms(&mut self, block: Block, depth: u32, nesting: u32) {
        let Some(level) = self.lines.get(block.from).map(|line| line.depth) else { return };
        let is_of_arm = |at: &usize| self.lines[*at].depth <= level && is_label(trim(self.lines[*at].code));
        let labels: Vec<_> = (block.from..block.end).filter(is_of_arm).collect();
        for (n, at) in labels.iter().enumerate() {
            let end = labels.get(n + 1).copied().unwrap_or(block.end);
            self.statements(at + 1, end, depth + 1, nesting);
        }
    }

    /// The lines of the block that a line opens, with its brace on this line or the next one.
    ///
    // port: src/core/control-flow-regex.ts#bodyRange@6f683d631d71
    fn block(&self, at: usize, to: usize) -> Block {
        let end = self.block_end(at, to);
        if end == at + 1 && self.lines.get(end).is_some_and(|next| next.is_punctuation() && next.code.contains('{')) {
            return Block { from: at + 2, end: self.block_end(at + 1, to) };
        }
        Block { from: at + 1, end }
    }

    /// The line behind all that stand deeper than this one.
    ///
    // port: src/core/control-flow-regex.ts#blockEnd@a8e741a1149b
    fn block_end(&self, at: usize, to: usize) -> usize {
        let deeper = |row: &usize| self.lines[*row].depth > self.lines[at].depth;
        let inside = (at + 1..to).take_while(deeper).count();
        at + 1 + inside
    }
}

/// A line that begins a function in a function.
///
// port: src/core/control-flow-regex.ts#DEFAULT_NESTED_FUNCTION@20ded337da28
fn opens_function(code: &str) -> bool {
    js_regex!(r"(?:\bfunction\b|=>\s*\{\s*$|\bfunc\s*\(|\bfn\s+\w+\s*\(|\|[^|]*\|\s*\{\s*$|\bdo\s*\|)").test(code)
}

/// The logical operators of a text.
///
// port: src/extractors/shared/complexity-defaults.ts#REGEX_COMPLEXITY_DEFAULT@13fba7f95a5b
fn operators(text: &str) -> u32 {
    let bytes = text.as_bytes();
    let (mut found, mut at) = (0, 0);
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'&' | b'|' if bytes.get(at + 1) == Some(byte) => {
                found += 1;
                at += 2;
            }
            byte if is_word_byte(*byte) => {
                let len = bytes[at..].iter().take_while(|byte| is_word_byte(**byte)).count();
                found += u32::from(is_logical_word(bytes, at, len));
                at += len;
            }
            _ => at += 1,
        }
    }
    found
}

/// How often `a ? b : c` stands in code.
///
// port: src/core/control-flow-regex.ts#TERNARY@1d5d6b3c5ad2
// port: src/core/control-flow-regex.ts#countsTernaries@fa9e500c3679
fn conditionals(code: &str) -> usize {
    code.match_indices('?').filter(|(at, _)| code[..*at].ends_with(is_space) && code[at + 1..].starts_with(is_space)).count()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forms::Quoted;
    use file_core::pieces::each_text;

    const LEXICON: Lexicon = Lexicon {
        line_comment: "//",
        block_comment: ("/*", "*/"),
        nests: false,
        strings: &[Quoted { quote: b'"', escapes: true, multiline: false }],
        raw_string: None,
    };
    const PLAIN: Blocks = Blocks { statements: &[], quotes: b"\"'`", character_literals: false, multiline_strings: false, expressions: None };
    const LONG_STRINGS: Blocks = Blocks {
        statements: &[BlockStatement { word: "select", tail: Tail::Open, kind: Kind::Switch }],
        quotes: b"\"`",
        character_literals: true,
        multiline_strings: true,
        expressions: None,
    };
    const REPEATS: Blocks = Blocks {
        statements: &[BlockStatement { word: "repeat", tail: Tail::Open, kind: Kind::LoopBefore }],
        quotes: b"\"",
        character_literals: false,
        multiline_strings: false,
        expressions: None,
    };

    fn measures(text: &str, blocks: &Blocks) -> (u32, u32) {
        let found = measured(text, &LEXICON, blocks, true);
        (found.cognitive, found.nesting_depth)
    }

    /// The measures of a function with these lines in its body.
    fn of_body(lines: &[&str]) -> (u32, u32) {
        measures(&format!("void kick() {{\n{}\n}}", lines.join("\n")), &PLAIN)
    }

    #[test]
    fn what_breaks_the_way_counts_the_more_the_deeper_it_stands() {
        assert_eq!((of_body(&["pass();"]), measures("", &PLAIN)), ((0, 0), (0, 0)));
        let ways = ["if (a && b) {", "for (;;) {", "c = d || e;", "}", "} else if (c || d) {", "pass();", "} else {", "if (f) {", "pass();", "}", "}"];
        assert_eq!(of_body(&ways), (10, 2));
        assert_eq!(of_body(&["switch (a && b) {", "case 1:", "if (c) {", "pass();", "}", "default:", "return d && e;", "}"]), (4, 2));
        assert_eq!(of_body(&["return clubs.map(club -> a || function(b) {", "if (c) {", "break;", "}", "});"]), (4, 2));
        // An `else` under a line with the brace alone is not found, nor what stands in it.
        assert_eq!(of_body(&["if (a) {", "pass();", "}", "else {", "while (b) {", "pass();", "}", "}"]), (1, 1));
        // The block of another line is not read.
        assert_eq!(of_body(&["lock {", "if (a) {", "pass();", "}", "}"]), (0, 0));
    }

    #[test]
    fn what_handles_a_failure_counts_and_what_is_tried_does_not() {
        let tried = ["try {", "if (a) {", "pass();", "}", "} catch (Foul f) {", "if (b) {", "pass();", "}", "} finally {", "if (c) {", "pass();", "}", "}"];
        assert_eq!(of_body(&tried), (5, 2));
    }

    #[test]
    fn statements_on_one_line_are_read() {
        assert_eq!(measures("void kick() { if (a) return b; c = d || e; }", &PLAIN), (2, 1));
        assert_eq!(of_body(&["if (a && b) return c && d;", "while (a) { b; c ? 1 : 2; }"]), (6, 2));
        // A comment and a string have none.
        assert_eq!(of_body(&["return a ? b : c && d; // and so", "puts(\"a || b\"); /* a || b */", "return \"${a || b} || c\";"]), (3, 1));
    }

    #[test]
    fn a_body_begins_behind_a_head_of_several_lines() {
        assert_eq!(measures("void kick(int a,\n  int b)\n{\n  if (a) {\n    pass();\n  }\n}", &PLAIN), (1, 1));
    }

    #[test]
    fn a_language_has_statements_and_strings_of_its_own() {
        let repeated = "func kick() {\n  repeat {\n    if a {\n      pass()\n    }\n  } while (b && c)\n  repeat {\n    pass()\n  }\n}";
        assert_eq!((measures(repeated, &REPEATS), measures(repeated, &PLAIN)), ((5, 2), (1, 0)));
        let selected = "func Kick() {\n\tquery := `one {\ntwo`\n\tselect {\n\tcase <-done:\n\t\tif a && b {\n\t\t\tpass()\n\t\t}\n\t}\n}";
        assert_eq!(measures(selected, &LONG_STRINGS), (4, 2));
        let said = "func Kick() {\n\tquery := `one && two\nthree && {`\n\tif c == '\"' {\n\t\tpass()\n\t} else if (a) && b {\n\t\tpass(a || b)\n\t}\n}";
        assert_eq!(measures(said, &LONG_STRINGS), (4, 1));
    }

    #[test]
    fn the_operators_of_a_text_are_those_of_the_patterns() {
        let (logical, conditional) =
            (js_regex!(r"&&|\|\||(?<!\.)\b(?:and|or|andalso|orelse)\b|(?<=\.)(?:and|or)(?=\.)", "g"), js_regex!(r"(?<=\s)\?(?=\s)", "g"));
        each_text(&["&", "|", "and", "or", "orelse", "also", "_", " ", "\n", "?", "é", "\u{a0}", "."], 5, |text| {
            assert_eq!(operators(text) as usize, logical.match_all(text).count(), "{text:?}");
            assert_eq!(conditionals(text), conditional.match_all(text).count(), "{text:?}");
        });
    }
}
