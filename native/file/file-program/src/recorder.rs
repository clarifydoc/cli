//! The calls of a body: which of those that are found stay, and how they are found in the lines where there is no tree.

use std::borrow::Cow;

use file_core::{has, is_keyword_as_written, is_noise, Blanked, Line};
use js_regex::{js_regex, JsRegex};
use lookup::LookupMap;
use model::{is_word, trim_end};

use crate::call::{Call, CallList};
use crate::forms::Forms;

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
}

/// Takes calls, each name once: where it stands first.
///
// port: src/extractors/plugins/shared/regex-base.ts#callRecorder@44ad97d17b2f
#[derive(Default)]
pub struct Recorder<'t> {
    calls: CallList<'t>,
    /// By the name, and whether it is a last part whose receiver has no name: the place in the list. None: it is held.
    seen: LookupMap<(Cow<'t, str>, bool), Option<usize>>,
}

impl<'t> Recorder<'t> {
    pub fn add(&mut self, found: FoundCall<'t>) {
        let FoundCall { name, leaf, line, column, fallback_name, receiver_cut } = found;
        if name.is_empty() || (!name.contains(['.', ':', '>']) && is_keyword_as_written(&leaf)) {
            return;
        }
        let key = (name.clone(), receiver_cut && name == leaf);
        if let Some(first) = self.seen.get(&key) {
            if let (Some(at), true) = (*first, receiver_cut) {
                self.calls[at].receiver_cut = true;
            }
            return;
        }
        let mut call = Call::new(name, line, column);
        call.receiver_cut = receiver_cut;
        if fallback_name.is_some() {
            call.facts_mut().fallback_name = fallback_name;
        }
        let is_held = is_noise(&leaf);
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

/// The calls that a tree gives, in the order in which the patterns find them: on one line the chains come first, a short one
/// before a long one.
///
// port: src/extractors/plugins/shared/antlr-calls.ts#recordPatternCalls@54bf357878f5
// port: src/extractors/plugins/shared/antlr-calls.ts#chainDepthOf@1837724da7a8
pub fn record(mut found: Vec<FoundCall<'_>>) -> CallList<'_> {
    found.sort_by_cached_key(|call| {
        let depth = if call.name.contains("()") { call.name.matches("()").count() } else { usize::MAX };
        (call.line, depth, call.column)
    });
    let mut recorder = Recorder::default();
    found.into_iter().for_each(|call| recorder.add(call));
    recorder.finish()
}

/// The patterns of a call that a language has besides `name(` and `receiver.name(`: a member of what one, two and three calls
/// give. The groups are the names of the chain from its head on: one more than it has calls.
pub type ChainPatterns = fn() -> [&'static JsRegex; 3];

/// Reads the calls of lines: `from` has a place and a line, and the lines go on behind it up to `to`, from 1.
///
// port: src/extractors/plugins/shared/regex-base.ts#extractCallsFromBody@58732f2e1100
pub fn calls_in<'t>(forms: &Forms<'t>, chains: ChainPatterns, inline: Option<(usize, usize)>, rows: std::ops::Range<usize>) -> CallList<'t> {
    let mut scan = Scan { chains, recorder: Recorder::default(), blanked: Blanked::default(), taken: Vec::new() };
    if let Some((row, from)) = inline {
        scan.read(&forms.calls[row], row, from);
    }
    for (row, line) in forms.calls.iter().enumerate().take(rows.end).skip(rows.start) {
        scan.read(line, row, 0);
    }
    scan.recorder.finish()
}

/// The calls of lines that stand in no form of a file: those of what lies outside of its functions.
pub fn calls_of_lines<'t>(lines: &[Line<'t>], chains: ChainPatterns) -> CallList<'t> {
    let mut scan = Scan { chains, recorder: Recorder::default(), blanked: Blanked::default(), taken: Vec::new() };
    lines.iter().enumerate().for_each(|(row, line)| scan.read(line, row, 0));
    scan.recorder.finish()
}

struct Scan<'t> {
    chains: ChainPatterns,
    recorder: Recorder<'t>,
    blanked: Blanked,
    /// Where in the line the chains stand.
    taken: Vec<std::ops::Range<usize>>,
}

impl<'t> Scan<'t> {
    fn read(&mut self, whole: &Line<'t>, row: usize, from: usize) {
        if !whole.has(has::PAREN) || whole.is_comment() {
            return;
        }
        let part = if from == 0 { *whole } else { Line::new(&whole.text[from..]) };
        let code = self.blanked.line(&part);
        let text = part.text;
        let line = row as u32 + 1;
        let column = |at: usize| whole.column(from + at) as u32;
        self.taken.clear();
        if code.contains(").") {
            for (depth, pattern) in (self.chains)().into_iter().enumerate() {
                for found in pattern.match_all(code) {
                    let mut names = (1..=depth + 2).filter_map(|group| found.span(group)).map(|span| &text[span]).collect::<Vec<_>>();
                    let leaf = names.pop().unwrap_or_default();
                    let name = names.iter().flat_map(|name| [*name, "()."]).chain([leaf]).collect::<String>();
                    self.recorder.add(FoundCall { name: name.into(), leaf: leaf.into(), line, column: column(found.start()), ..FoundCall::default() });
                    self.taken.push(found.range());
                }
            }
        }
        if !code.contains('(') {
            return;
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
            if before.ends_with(b">::") && is_noise(written) {
                continue;
            }
            if matches!(before.last(), Some(b'.' | b':' | b'$')) && self.taken.iter().any(|taken| taken.start < at && at < taken.end) {
                continue;
            }
            let name = if written.contains(['?', '!']) { Cow::Owned(written.replacen("?.", ".", 1).replacen("!.", ".", 1)) } else { Cow::Borrowed(written) };
            let leaf = written.rsplit('.').next().unwrap_or(written);
            let receiver_cut = name.contains('.') && before.last() == Some(&b'.') && !is_own_head(&code[..at]);
            self.recorder.add(FoundCall { name, leaf: leaf.into(), line, column: column(at), fallback_name: None, receiver_cut });
        }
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
    use std::sync::LazyLock;

    /// The patterns as a language makes them, of a head and the steps behind it.
    static CHAINS: LazyLock<[JsRegex; 3]> = LazyLock::new(|| {
        const CALL: &str = r"\s*\((?:[^()]|\([^()]*\))*\)\.(\w+)";
        [1, 2, 3].map(|steps| JsRegex::new(&format!(r"(?<![\w.])(\w+){}\s*\(", CALL.repeat(steps)), "g").expect("a pattern"))
    });

    fn chains() -> [&'static JsRegex; 3] {
        CHAINS.each_ref()
    }

    fn told(calls: &CallList) -> Vec<String> {
        let tell = |call: &Call, held: &str| format!("{held}{}{} {}:{}", call.name, if call.receiver_cut { "*" } else { "" }, call.line, call.column);
        calls.iter().map(|call| tell(call, "")).chain(calls.held().map(|call| tell(call, "?"))).collect()
    }

    fn calls(text: &str, inline: Option<(usize, usize)>) -> Vec<String> {
        let all = blankings(text);
        let forms = all.forms();
        told(&calls_in(&forms, chains, inline, inline.map_or(0, |(row, _)| row + 1)..forms.count()))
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
        let list = record(vec![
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
        let list = record(vec![found("kick", 1, 0), cut("kick", 3), cut("kick", 5), found("club.goal", 1, 6), cut("club.goal", 8), cut("a.close", 9)]);
        assert_eq!(told(&list), ["kick 1:0", "kick* 1:3", "club.goal* 1:6", "?a.close* 1:9"]);
        assert_eq!(list[1].facts().fallback_name.as_deref(), Some("pass"));
    }
}
