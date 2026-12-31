//! The calls of a body: which of those that are found stay, and how they are found in the lines where there is no tree.

use std::borrow::Cow;
use std::ops::Range;

use file_core::facts::{Call, CallFacts, CallList, ReceiverSource};
use file_core::{is_keyword, is_keyword_as_written, is_noise, Blanked, Line};
use js_regex::js_regex;
use lookup::LookupMap;
use model::{is_space, is_word, trim_end, trim_start};

use crate::forms::Forms;
use crate::program::Language;

/// A call and the point with the member behind it, in the pattern of a chain ([`Language::chains`]): it stands behind the head as
/// often as the chain has calls, and [`CHAIN_END`] behind the last one.
///
// port: src/extractors/plugins/shared/call-chains.ts#callChainPatterns@7414d9762ced
// port: src/extractors/plugins/shared/call-chains.ts#ARGS@82ab32040418
pub const CHAIN_STEP: &str = r"\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)";
pub const CHAIN_END: &str = r"\s*\(";

/// A call that a reader of the text found.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct FoundCall<'t> {
    pub name: Cow<'t, str>,
    /// The last part of the name.
    pub leaf: Cow<'t, str>,
    pub line: u32,
    pub column: u32,
    pub fallback_name: Option<Cow<'t, str>>,
    /// The receiver goes on before what the name says of it.
    pub receiver_cut: bool,
    /// The name is written through a path of the project: it is none of a library, though many have one like it.
    pub keeps_noise: bool,
    /// What the text says of its receiver besides the name.
    pub receiver: Option<Box<Receiver<'t>>>,
}

impl FoundCall<'_> {
    /// The call of a text that does not last. Such a text says of a receiver what a path says.
    fn into_owned<'o>(self) -> FoundCall<'o> {
        let own = |text: Cow<str>| Cow::Owned(text.into_owned());
        let receiver = self.receiver.map(|receiver| {
            let Receiver { of, fallback_of, fallback_trait, .. } = *receiver;
            Box::new(Receiver { of: of.map(own), fallback_of: fallback_of.map(own), fallback_trait: fallback_trait.map(own), nearest: None })
        });
        FoundCall { name: own(self.name), leaf: own(self.leaf), fallback_name: self.fallback_name.map(own), receiver, ..self }
    }
}

/// What a path, or the nearest of several bindings of a name, says of the receiver of a call.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Receiver<'t> {
    /// Its type, as the path before the name writes it.
    pub of: Option<Cow<'t, str>>,
    /// The type that `fallback_name` is a member of.
    pub fallback_of: Option<Cow<'t, str>>,
    /// The trait or interface that has the member where the type has none.
    pub fallback_trait: Option<Cow<'t, str>>,
    pub nearest: Option<Nearest<'t>>,
}

/// What the nearest of several bindings of a receiver's name says. One that says nothing is a binding too.
#[derive(Debug, Default, Clone, PartialEq, Eq, Hash)]
pub struct Nearest<'t> {
    pub of: Option<Cow<'t, str>>,
    pub source: ReceiverSource<'t>,
}

/// Takes calls, each name once: where it stands first.
///
// port: src/extractors/plugins/shared/regex-base.ts#callRecorder@44ad97d17b2f
pub struct Recorder<'t> {
    /// Whether a word is none of the names of calls ([`Language::KEYWORDS_AS_WRITTEN`]).
    is_keyword: fn(&str) -> bool,
    calls: CallList<'t>,
    /// The place in the list. None: it is held.
    seen: LookupMap<Key<'t>, Option<usize>>,
}

/// What makes two calls of a function one: the name, whether it is a last part whose receiver has no name, and what is said of
/// the receiver and is not in the name.
type Key<'t> = (Cow<'t, str>, bool, Option<Box<(Option<Cow<'t, str>>, Option<Nearest<'t>>)>>);

impl<'t> Recorder<'t> {
    pub fn new<L: Language>() -> Recorder<'t> {
        let is_keyword = if L::KEYWORDS_AS_WRITTEN { is_keyword_as_written } else { is_keyword };
        Recorder { is_keyword, calls: CallList::default(), seen: LookupMap::new() }
    }

    pub fn add(&mut self, found: FoundCall<'t>) {
        let FoundCall { name, leaf, line, column, fallback_name, receiver_cut, keeps_noise, receiver } = found;
        if name.is_empty() || (!name.contains(['.', ':', '>']) && (self.is_keyword)(&leaf)) {
            return;
        }
        let of = receiver.as_ref().and_then(|receiver| receiver.of.as_ref());
        let unspelled = of.filter(|of| !is_spelled(&name, of)).cloned();
        let nearest = receiver.as_ref().and_then(|receiver| receiver.nearest.clone());
        let is_stated = of.is_some();
        let said = (unspelled.is_some() || nearest.is_some()).then(|| Box::new((unspelled, nearest)));
        let key = (name.clone(), receiver_cut && name == leaf, said);
        if let Some(first) = self.seen.get(&key) {
            if let (Some(at), true) = (*first, receiver_cut) {
                self.calls[at].receiver_cut = true;
            }
            return;
        }
        let name_parts = name.split('.').count();
        let mut call = Call::new(name, line, column);
        call.receiver_cut = receiver_cut;
        if fallback_name.is_some() {
            call.facts_mut().fallback_name = fallback_name;
        }
        if let Some(receiver) = receiver {
            say_receiver(call.facts_mut(), *receiver, name_parts);
        }
        let is_held = !is_stated && !keeps_noise && is_noise(&leaf);
        self.seen.insert(key, (!is_held).then_some(self.calls.len()));
        if is_held {
            self.calls.hold(call);
        } else {
            self.calls.push(call);
        }
    }

    pub fn finish(self) -> CallList<'t> {
        self.calls
    }
}

/// A call takes over what is said of its receiver. Its name has some parts.
///
// port: src/extractors/shared/call-graph.ts#stateNearerReceiver@6c4ee475c579
fn say_receiver<'t>(facts: &mut CallFacts<'t>, said: Receiver<'t>, name_parts: usize) {
    if said.of.is_some() {
        facts.order = vec![("receiverType", "passed"), ("receiverCut", "passed")];
    }
    facts.receiver_type = said.of;
    facts.fallback_of = said.fallback_of;
    facts.fallback_trait = said.fallback_trait;
    let Some(Nearest { of, source }) = said.nearest else { return };
    facts.receiver_untyped = true;
    // A type with a point goes the way of a declared one: a module or a package can stand before it.
    let is_plain = of.as_deref().is_some_and(|of| !of.is_empty() && !of.contains('.'));
    if is_plain && !source.is_element && !source.is_awaited && name_parts == 2 {
        facts.receiver_type = of;
    } else if of.is_some() || source.from.is_some() {
        facts.receiver_from = Some(ReceiverSource { of, ..source });
    }
}

/// Whether what a name has before its last part is a type, or a path that ends with it: then the name says the type itself.
fn is_spelled(name: &str, of: &str) -> bool {
    if name == of {
        return true;
    }
    let leaf = name.rfind(['.', ':', '>']).map_or(0, |at| at + 1);
    let path = &name[..leaf];
    let Some(owner) = [".", "::", "->"].iter().find_map(|between| path.strip_suffix(between)) else { return false };
    owner.strip_suffix(of).is_some_and(|before| before.is_empty() || [".", "::", "->"].iter().any(|between| before.ends_with(between)))
}

/// The calls that a tree gives, in the order in which the patterns find them: on one line the chains come first, a short one
/// before a long one.
///
// port: src/extractors/plugins/shared/antlr-calls.ts#recordPatternCalls@54bf357878f5
// port: src/extractors/plugins/shared/antlr-calls.ts#chainDepthOf@1837724da7a8
pub fn record<L: Language>(mut found: Vec<FoundCall<'_>>) -> CallList<'_> {
    found.sort_by_cached_key(|call| {
        let depth = if call.name.contains("()") { call.name.matches("()").count() } else { usize::MAX };
        (call.line, depth, call.column)
    });
    let mut recorder = Recorder::new::<L>();
    found.into_iter().for_each(|call| recorder.add(call));
    recorder.finish()
}

/// A part of a line that calls are read from.
#[derive(Clone, Copy)]
pub struct CallLine<'t, 'c> {
    /// As it is written, without comments of several lines and what else is no call.
    pub text: &'t str,
    /// The same with what stands in strings blanked, each at its place.
    pub code: &'c str,
}

/// Reads the calls of lines: `inline` has a row and a place in its line, and the lines of `rows` follow. A line of `rows` is
/// what `line_at` has for it.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractCallsFromBody@700f9d3dd276
pub fn calls_in<'t, L: Language>(line_at: &dyn Fn(usize) -> Line<'t>, inline: Option<(usize, usize)>, rows: Range<usize>) -> CallList<'t> {
    let mut scan = Scan { line_at, recorder: Recorder::new::<L>(), blanked: Blanked::default(), pending: None };
    if let Some((row, from)) = inline {
        scan.take::<L>(row, from);
    }
    rows.for_each(|row| scan.take::<L>(row, 0));
    scan.flush::<L>();
    scan.recorder.finish()
}

/// The calls between two places of a file, each a line and a byte of it.
pub fn calls_between<'t, L: Language>(forms: &Forms<'t>, begin: (usize, usize), end: (usize, usize)) -> CallList<'t> {
    let line_at = |row| {
        let line = forms.call_line(row);
        if row == end.0 {
            Line::new(&line.text[..end.1])
        } else {
            line
        }
    };
    calls_in::<L>(&line_at, Some(begin), begin.0 + 1..end.0 + 1)
}

/// The calls of lines that stand in no form of a file: those of what lies outside of its functions.
pub fn calls_of_lines<'t, L: Language>(lines: &[Line<'t>]) -> CallList<'t> {
    calls_in::<L>(&|row| lines[row], None, 0..lines.len())
}

/// How many lines a point joins at the most.
const JOINED_LINES: usize = 100;

/// How many lines a literal before a point is looked for in.
const LITERAL_LINES: usize = 1000;

/// A part of a text: what stands from `start` on is the line of `row` from `from` on.
#[derive(Clone, Copy)]
struct Part<'t> {
    start: usize,
    row: usize,
    line: Line<'t>,
    from: usize,
}

/// A text that calls are read from: a line, or several that a point joins (`club.squad()` and `.train(3)` below it).
struct Pending<'t> {
    parts: Vec<Part<'t>>,
    /// The text and its code, once there are several lines.
    joined: Option<(String, String)>,
    /// It ends with a point, so the member stands on the next line.
    goes_on: bool,
}

struct Scan<'t, 'l> {
    line_at: &'l dyn Fn(usize) -> Line<'t>,
    recorder: Recorder<'t>,
    blanked: Blanked,
    pending: Option<Pending<'t>>,
}

impl<'t> Scan<'t, '_> {
    /// Takes the line of a row: to the text that it goes on with, or as a text of its own.
    fn take<L: Language>(&mut self, row: usize, from: usize) {
        let line = (self.line_at)(row);
        if line.is_comment() {
            return;
        }
        let whole = Line::new(&line.text[from..]);
        let code = self.blanked.line(&whole);
        let code = trim_end(code);
        let head = code.len() - trim_start(code).len();
        if code.is_empty() {
            return;
        }
        let goes_on = goes_on(code);
        if let Some(text) = self.pending.as_mut().filter(|text| text.parts.len() < JOINED_LINES && (text.goes_on || begins_with_point(&code[head..]))) {
            let (written, read) = text.joined.get_or_insert_with(|| {
                let first = Line::new(&text.parts[0].line.text[text.parts[0].from..]);
                (first.text.to_string(), Blanked::default().line(&first).to_string())
            });
            read.truncate(trim_end(read).len());
            written.truncate(read.len());
            text.parts.push(Part { start: read.len(), row, line, from: from + head });
            written.push_str(&whole.text[head..]);
            read.push_str(&code[head..]);
            text.goes_on = goes_on;
            return;
        }
        self.flush::<L>();
        self.pending = Some(Pending { parts: vec![Part { start: 0, row, line, from }], joined: None, goes_on });
    }

    /// Reads the calls of the text that no line goes on with.
    fn flush<L: Language>(&mut self) {
        let Some(Pending { parts, joined, .. }) = self.pending.take() else { return };
        let recorder = &mut self.recorder;
        match &joined {
            Some((text, code)) => read::<L>(CallLine { text, code }, &parts, &|row| (self.line_at)(row), &mut |call| recorder.add(call.into_owned())),
            None => {
                let Part { line, from, .. } = parts[0];
                let line = Line::new(&line.text[from..]);
                read::<L>(CallLine { text: line.text, code: self.blanked.line(&line) }, &parts, self.line_at, &mut |call| recorder.add(call));
            }
        }
    }
}

/// A `.` that is no range.
fn begins_with_point(code: &str) -> bool {
    code.starts_with('.') && !code.starts_with("..")
}

/// The same at the end.
fn ends_with_point(code: &str) -> bool {
    code.ends_with('.') && !code.ends_with("..")
}

/// Whether a member goes on behind the text. The point of a number (`2.`) selects none, the one behind a field of a tuple does
/// (`pair.0.`).
///
// port: src/extractors/plugins/shared/regex-base.ts#endsWithDot@64548f900485
fn goes_on(code: &str) -> bool {
    if !ends_with_point(code) {
        return false;
    }
    let before = &code[..code.len() - 1];
    let head = before.trim_end_matches(is_word);
    !before[head.len()..].starts_with(|sign: char| sign.is_ascii_digit()) || ends_with_point(head)
}

/// The point that the name at a place is a member behind.
fn point_before(code: &str, at: usize) -> Option<usize> {
    let before = code[..at].trim_end_matches([' ', '\t']);
    ends_with_point(before).then(|| before.len() - 1)
}

/// The type of the literal that ends right before a place in the line of a row: `Kit { size: 3 }`, over lines too.
fn literal_type<'t>(line_at: &dyn Fn(usize) -> Line<'t>, row: usize, to: usize) -> Option<&'t str> {
    let mut blanked = Blanked::default();
    let mut depth = 0;
    for above in (0..=row).rev().take(LITERAL_LINES) {
        let line = line_at(above);
        let code = blanked.line(&line);
        let code = if above == row { &code[..to] } else { code };
        for (at, sign) in code.char_indices().rev() {
            match sign {
                '}' => depth += 1,
                '{' => {
                    depth -= 1;
                    if depth == 0 {
                        let name = js_regex!(r"\b([A-Z]\w*)$").exec(trim_end(&code[..at]), 0)?.span(1)?;
                        // `match KIND {` opens a block and makes nothing.
                        // port: src/extractors/plugins/shared/regex-base.ts#BLOCK_HEAD@fe5aacd3d7a0
                        let is_block = js_regex!(r"\b(?:match|if|while|for)\b[^(\[{};]*$").test(&code[..name.start]);
                        return (!is_block).then(|| &line.text[name]);
                    }
                }
                _ if depth == 0 && !is_space(sign) => return None,
                _ => {}
            }
        }
    }
    None
}

/// Reads the calls of a text.
fn read<'x, L: Language>(CallLine { text, code }: CallLine<'x, '_>, parts: &[Part], line_at: &dyn Fn(usize) -> Line<'x>, add: &mut dyn FnMut(FoundCall<'x>)) {
    if !code.contains('(') {
        return;
    }
    let part_of = |at: usize| parts.iter().rfind(|part| part.start <= at).unwrap_or(&parts[0]);
    let placed = |at: usize, call: FoundCall<'x>| {
        let part = part_of(at);
        FoundCall { line: part.row as u32 + 1, column: part.line.column(at - part.start + part.from) as u32, ..call }
    };
    // Where the calls stand that are read already.
    let mut taken: Vec<Range<usize>> = Vec::new();
    L::own_calls(CallLine { text, code }, &mut |at, call| {
        add(placed(at.start, call));
        taken.push(at);
    });
    if code.contains(").") {
        for (depth, pattern) in L::chains().into_iter().enumerate() {
            // One may lie in what another one passes.
            let mut from = 0;
            while let Some(found) = pattern.exec(code, from) {
                from = found.start() + 1;
                let mut names = (1..=depth + 2).filter_map(|group| found.span(group)).map(|span| &text[span]).collect::<Vec<_>>();
                let leaf = names.pop().unwrap_or_default();
                let head = L::chain_head(names[0]);
                let name = std::iter::once(&*head).chain(names[1..].iter().copied()).flat_map(|name| [name, "()."]).chain([leaf]).collect::<String>();
                add(placed(found.start(), FoundCall { name: name.into(), leaf: leaf.into(), ..FoundCall::default() }));
            }
        }
    }
    for found in js_regex!(r"\b([a-zA-Z_]\w*(?:[?!]?\.[a-zA-Z_]\w*)?)\s*\(", "g").match_all(code) {
        let at = found.start();
        let before = &code.as_bytes()[..at];
        // The receiver is what a call or an index gives: it has no name.
        if before.ends_with(b").") || before.ends_with(b"].") {
            continue;
        }
        let Some(span) = found.span(1) else { continue };
        let written = &text[span];
        // A name behind a path is a part of it, also where nothing could read the path.
        if L::claims_leaf(code, at) || before.ends_with(b"::") {
            continue;
        }
        if let Some(point) = point_before(code, at).filter(|_| !written.contains('.')) {
            let part = part_of(point);
            let of = if L::TYPED_LITERALS { literal_type(line_at, part.row, point - part.start + part.from) } else { None };
            if let Some(of) = of {
                let receiver = Receiver { of: Some(of.into()), ..Receiver::default() };
                add(placed(
                    at,
                    FoundCall { name: [of, ".", written].concat().into(), leaf: written.into(), receiver: Some(receiver.into()), ..FoundCall::default() },
                ));
            }
            continue;
        }
        if matches!(before.last(), Some(b'.' | b':' | b'$')) && taken.iter().any(|taken| taken.start < at && at < taken.end) {
            continue;
        }
        let name = if written.contains(['?', '!']) { Cow::Owned(written.replacen("?.", ".", 1).replacen("!.", ".", 1)) } else { Cow::Borrowed(written) };
        let leaf = written.rsplit('.').next().unwrap_or(written);
        let receiver_cut = name.contains('.') && before.last() == Some(&b'.') && !is_own_head(&code[..at]);
        add(placed(at, FoundCall { name, leaf: leaf.into(), receiver_cut, ..FoundCall::default() }));
    }
}

/// Whether what stands before a name is the object itself: `self.`, `this.`.
fn is_own_head(before: &str) -> bool {
    let word = trim_end(&before[..before.len() - 1]);
    ["self", "this", "Self"].iter().any(|own| word.strip_suffix(own).is_some_and(|rest| !rest.ends_with(|c| is_word(c) || matches!(c, '$' | '.'))))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::forms::tests::blankings;
    use crate::tests::Pitch;
    use file_core::facts::Handed;
    use file_core::pieces::json;

    fn told(calls: &CallList) -> Vec<String> {
        let tell = |call: &Call, held: &str| format!("{held}{}{} {}:{}", call.name, if call.receiver_cut { "*" } else { "" }, call.line, call.column);
        calls.iter().map(|call| tell(call, "")).chain(calls.held().map(|call| tell(call, "?"))).collect()
    }

    fn calls(text: &str, inline: Option<(usize, usize)>) -> Vec<String> {
        let all = blankings(text);
        let forms = all.forms();
        told(&calls_in::<Pitch>(&|row| forms.call_line(row), inline, inline.map_or(0, |(row, _)| row + 1)..forms.count()))
    }

    #[test]
    fn the_calls_of_lines_are_found() {
        assert_eq!(calls("kick(1); if (a) Return(b); club.goal ( \"pass(\" )", None), ["kick 1:0", "Return 1:16", "club.goal 1:27"]);
        assert_eq!(calls("// kick(\né = pass() // goal(\nbay.kick(); kick(); kick()", None), ["pass 2:4", "bay.kick 3:0", "kick 3:12"]);
        assert_eq!(calls("func goal() { kick() }\npass()", Some((0, 11))), ["kick 1:14", "pass 2:0"]);
    }

    #[test]
    fn a_receiver_that_goes_on_before_is_said() {
        assert_eq!(calls("a.club.kick(); b.kick(); club.kick()", None), ["club.kick* 1:2", "b.kick 1:15"]);
        assert_eq!(calls("club.kick(); a.club.kick()", None), ["club.kick* 1:0"]);
        assert_eq!(calls("self.club.kick(); this . club.pass(); myself.club.goal()", None), ["club.kick 1:5", "club.pass 1:25", "club.goal* 1:45"]);
    }

    #[test]
    fn a_member_of_what_a_call_gives_is_a_chain() {
        assert_eq!(calls("club(a(b)).kick(c).goal(); d[0].pass(); (e).pass()", None), ["club().kick 1:0", "club().kick().goal 1:0", "club 1:0", "a 1:5"]);
    }

    #[test]
    fn a_point_joins_lines() {
        assert_eq!(
            calls("squad()\n  // the coach\n\n  .train(3).\n  rest()\n..kick()", None),
            ["squad().train 1:0", "squad().train().rest 1:0", "squad 1:0", "kick 6:2"]
        );
        // Not the one of a number, but the one behind the field of a tuple.
        assert_eq!(calls("a = 2.\nkick(1)\n1_3. // half\npass(1)\npair.0.\ngoal(1)\n[0..2.\nrest(1)", None), ["kick 2:0", "pass 4:0", "rest 8:0"]);
        assert_eq!(calls("league::(a)::kick(1); pass(\"é goal(\")\n\"lap\".wash()", None), ["pass 1:22"]);
        assert_eq!(calls("a[0]\n .kick();\nKit {\n  size,\n}.wash()", None), ["Kit.wash 5:2"]);
        assert_eq!(calls("match KIND { }.wash(); if a == LIMIT { }.rest(); if (Kit { a }.dry()) {}", None), ["Kit.dry 1:63"]);
    }

    #[test]
    fn a_name_of_every_library_is_held() {
        assert_eq!(calls("append(a); club.close(); kick(); x>::len(a)", None), ["kick 1:25", "?append 1:0", "?club.close 1:11"]);
    }

    #[test]
    fn the_calls_of_a_tree_come_as_the_patterns_find_them() {
        let found = |name: &'static str, line, column| FoundCall {
            name: name.into(),
            leaf: name.rsplit('.').next().unwrap().into(),
            line,
            column,
            ..FoundCall::default()
        };
        let list = record::<Pitch>(vec![
            found("goal", 2, 4),
            found("a().b().c", 1, 0),
            found("kick", 1, 9),
            found("a().b", 1, 7),
            found("a", 1, 0),
            found("if", 1, 1),
            found("kick", 3, 1),
        ]);
        assert_eq!(told(&list), ["a().b 1:7", "a().b().c 1:0", "a 1:0", "kick 1:9", "goal 2:4"]);
        let cut = |name: &'static str, column| FoundCall { receiver_cut: true, fallback_name: Some("pass".into()), ..found(name, 1, column) };
        let list = record::<Pitch>(vec![found("kick", 1, 0), cut("kick", 3), cut("kick", 5), found("club.goal", 1, 6), cut("club.goal", 8), cut("a.close", 9)]);
        assert_eq!(told(&list), ["kick 1:0", "kick* 1:3", "club.goal* 1:6", "?a.close* 1:9"]);
        assert_eq!(list[1].facts().fallback_name.as_deref(), Some("pass"));
    }

    #[test]
    fn a_language_has_calls_of_its_own() {
        assert_eq!(
            calls("league::Club::close(1); goal(); Club::close(); fmt::len(); (a)::kick()", None),
            ["Club.close 1:0", "Club.close 1:32", "fmt::len 1:47", "goal 1:24"]
        );
        assert_eq!(calls("the_club(1).kick()", None), ["club().kick 1:0", "the_club 1:0"]);
    }

    #[test]
    fn a_name_says_the_type_where_its_path_ends_with_it() {
        for (name, is) in [("Club.kick", true), ("league::Club.kick", true), ("Club", true), ("ClubBay.kick", false), ("kick", false), ("MyClub.kick", false)] {
            assert_eq!(is_spelled(name, "Club"), is, "{name}");
        }
    }

    #[test]
    fn a_name_that_is_bound_twice_gives_two_calls() {
        let on = |column, of: Option<&'static str>, from: Option<&'static str>| {
            let source = ReceiverSource { from: from.map(Cow::from), ..ReceiverSource::default() };
            let nearest = Some(Nearest { of: of.map(Cow::from), source });
            FoundCall {
                name: "bay.kick".into(),
                leaf: "kick".into(),
                line: 1,
                column,
                receiver: Some(Receiver { nearest, ..Receiver::default() }.into()),
                ..FoundCall::default()
            }
        };
        let list = record::<Pitch>(vec![
            on(0, Some("Club"), None),
            on(1, Some("Club"), None),
            on(2, None, Some("squad()")),
            on(3, Some("l.Club"), None),
            on(4, None, None),
        ]);
        let said: Vec<_> =
            list.iter().map(|call| (call.column, call.receiver_type(), call.facts().receiver_from.is_some(), call.facts().receiver_untyped)).collect();
        assert_eq!(said, [(0, Some("Club"), false, true), (2, None, true, true), (3, None, true, true), (4, None, false, true)]);
    }

    #[test]
    fn what_a_path_says_of_a_receiver_stands_first() {
        let mut call = Call::new("Ranked.rank", 2, 4);
        let said = Receiver { of: Some("Ranked".into()), fallback_of: Some("Club".into()), fallback_trait: Some("Ranked".into()), nearest: None };
        say_receiver(call.facts_mut(), said, 2);
        call.facts_mut().fallback_name = Some("Club.rank".into());
        assert!(
            json(&call).ends_with(r#""column":4,"receiverType":"Ranked","fallbackName":"Club.rank","fallbackReceiverType":"Club","fallbackTrait":"Ranked"}"#)
        );
    }

    #[test]
    fn where_a_receiver_comes_from_is_written() {
        let mut call = Call::new("club.kick", 2, 4);
        let source =
            ReceiverSource { is_element: true, is_dereferenced: true, handed: Some(Handed { line: 1, argument: 0, param: 2 }), ..ReceiverSource::default() };
        say_receiver(call.facts_mut(), Receiver { nearest: Some(Nearest { of: Some("Club".into()), source }), ..Receiver::default() }, 2);
        let told = r#""receiverFrom":{"from":"","type":"Club","handed":{"line":1,"arg":0,"param":2},"element":true,"iterator":"dereferenced"}}"#;
        assert!(json(&call).ends_with(told), "{}", json(&call));
    }
}
