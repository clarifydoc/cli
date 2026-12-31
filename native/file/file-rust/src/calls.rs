//! The calls that only Rust writes: through a type (`Club::new(`), through a type in angle brackets, and through a path of
//! modules (`league::load(`).

use std::borrow::Cow;
use std::ops::Range;

use file_program::{blanked_text, CallLine, FoundCall, Receiver};
use js_regex::{js_regex, JsRegex};
use model::{is_space, trim_start};

use crate::qualified_self::{call_at, is_library_path, without_blanks};

type Add<'a, 't> = dyn FnMut(Range<usize>, FoundCall<'t>) + 'a;

/// Reads the calls of a line, one way to write them after the other. A path has blanks where type arguments stood.
///
// port: src/extractors/plugins/rust/index.ts#rustSpec@474f5083c9ff
pub fn own_calls<'t>(line: CallLine<'t, '_>, add: &mut Add<'_, 't>) {
    let CallLine { text, code } = line;
    if !code.contains("::") {
        return;
    }
    let through_type = js_regex!(r"(?:(?<![\w:.])((?:[A-Za-z_]\w*\s*::\s*)+))?\b([A-Z]\w*)\s*::\s*([a-zA-Z_]\w*)\s*\(", "g");
    for found in through_type.match_all(code) {
        let part = |group| found.span(group).map_or("", |span| &text[span]);
        let (of, leaf) = (part(2), part(3));
        let path = match without_blanks(part(1)) {
            Cow::Borrowed("") => Cow::Borrowed(of),
            before => [&*before, of].concat().into(),
        };
        // The path names the type, so the function is one of the project even where every library has one of its name.
        let call = if is_library_path(&path) {
            FoundCall { name: [&*path, "::", leaf].concat().into(), leaf: leaf.into(), keeps_noise: true, ..FoundCall::default() }
        } else {
            let receiver = Receiver { of: Some(path), ..Receiver::default() };
            FoundCall { name: [of, ".", leaf].concat().into(), leaf: leaf.into(), receiver: Some(receiver.into()), ..FoundCall::default() }
        };
        add(found.range(), call);
    }
    for found in js_regex!(r">\s*::\s*([a-zA-Z_]\w*)\s*\(", "g").match_all(code) {
        let call = found.span(1).and_then(|span| call_at(code, found.start(), &text[span]));
        call.into_iter().for_each(|call| add(found.range(), call));
    }
    for found in js_regex!(r"\bSelf::([a-zA-Z_]\w*)\s*\(", "g").match_all(code) {
        let leaf = found.span(1).map_or("", |span| &text[span]);
        add(found.range(), FoundCall { name: ["Self.", leaf].concat().into(), leaf: leaf.into(), ..FoundCall::default() });
    }
    for found in js_regex!(r"(?<![\w:.])((?:[a-z_]\w*\s*::\s*)+)([a-z_]\w*)\s*\(", "g").match_all(code) {
        let (Some(before), Some(leaf)) = (found.span(1), found.span(2)) else { continue };
        let whole = &text[before.start..leaf.end];
        let (before, leaf) = (without_blanks(&text[before]), &text[leaf]);
        let call = if before == "self::" {
            FoundCall { name: leaf.into(), leaf: leaf.into(), ..FoundCall::default() }
        } else {
            let keeps_noise = !["std::", "core::", "alloc::"].iter().any(|library| before.starts_with(library));
            FoundCall { name: without_blanks(whole), leaf: leaf.into(), keeps_noise, ..FoundCall::default() }
        };
        add(found.range(), call);
    }
}

/// A chain begins with a function, or with one of a type.
///
// port: src/extractors/plugins/rust/index.ts#RUST_CHAIN_HEAD@701fcab79e99
// port: src/extractors/plugins/shared/call-chains.ts#callChainPatterns@7414d9762ced
pub fn chains() -> [&'static JsRegex; 3] {
    [
        js_regex!(r"(?<![\w.:])((?:[A-Z]\w*\s*::\s*)?[A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\(", "g"),
        js_regex!(
            r"(?<![\w.:])((?:[A-Z]\w*\s*::\s*)?[A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\(",
            "g"
        ),
        js_regex!(
            r"(?<![\w.:])((?:[A-Z]\w*\s*::\s*)?[A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\((?:[^()]|\([^()]*\))*\)\.([A-Za-z_]\w*)\s*\(",
            "g"
        ),
    ]
}

/// `Club::new` is `Club.new`.
pub fn chain_head(written: &str) -> Cow<'_, str> {
    match written.split_once("::") {
        Some((of, name)) => [model::trim_end(of), ".", trim_start(name)].concat().into(),
        None => written.into(),
    }
}

/// Blanks a line that is an attribute, the types that a call is given (`parse::<Club>(`), and what reads like a call:
/// `let (a, b)`, `match (a, b)`, `impl Fn(u8)`.
///
// port: src/extractors/plugins/rust/index.ts#RUST_CODE@1031cac40d45
// port: src/extractors/plugins/rust/index.ts#TURBOFISH@0397c3a7a99f
// port: src/extractors/plugins/rust/index.ts#KEYWORD_PAREN@65be4bd6f753
pub fn call_code(line: &mut [u8]) {
    let written = std::str::from_utf8(line).unwrap_or_default();
    let head = written.trim_start_matches(is_space);
    if head.starts_with("#[") || head.starts_with("#![") {
        let blank = blanked_text(written);
        line.copy_from_slice(blank.as_bytes());
        return;
    }
    if !written.contains('(') {
        return;
    }
    if written.contains("::<") {
        blank_each(line, js_regex!(r"::<(?:[^<>()]|<(?:[^<>()]|<[^<>()]*>)*>)*>", "g"));
    }
    blank_each(line, js_regex!(r"\b(?:let|match|in|as|mut|ref|move|unsafe|loop|where|else|dyn|impl|Fn|FnMut|FnOnce)(?=\s*\()", "g"));
}

fn blank_each(line: &mut [u8], pattern: &JsRegex) {
    let written = std::str::from_utf8(line).unwrap_or_default();
    let blanks: Vec<_> = pattern.match_all(written).map(|found| (found.start(), blanked_text(found.as_str()))).collect();
    for (at, blank) in blanks {
        line[at..at + blank.len()].copy_from_slice(blank.as_bytes());
    }
}

#[cfg(test)]
mod tests {
    use crate::testkit::with_forms;
    use crate::Rust;

    /// The calls of a line, each with what is known of its receiver.
    fn read(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let calls = file_program::calls_in::<Rust>(forms, None, 0..forms.count());
            let told = |call: &file_program::Call| match &call.facts().receiver_type {
                Some(of) => format!("{} {of}", call.name),
                None => call.name.to_string(),
            };
            calls.iter().map(told).collect()
        })
    }

    #[test]
    fn a_call_through_a_path_has_its_type_or_its_module() {
        assert_eq!(read("Club::new(1); cup::Round::<u8>::open(); a::Kind::Of::go()"), ["Club.new Club", "Round.open cup::Round", "Of.go a::Kind::Of"]);
        assert_eq!(
            read("std::fmt::Display::fmt(a); tools::wrench(); self::kick(); crate::a::<u8>::park()"),
            ["std::fmt::Display::fmt", "tools::wrench", "kick", "crate::a::park"]
        );
        assert_eq!(read("<Club as Ranked>::rank(a); <[u8]>::chunks(b)"), ["Ranked.rank Ranked"]);
        assert_eq!(read("Self::play(a)"), ["Self.play Self"]);
    }

    #[test]
    fn what_only_reads_like_a_call_is_none() {
        assert_eq!(read("let (a, b) = kick::<Vec<u8>>(match (a) {});\n#[get(a)]\n#![allow(a)]\nplay(move (a), b)"), ["kick", "play"]);
        // Nor is a value whose name is a keyword of another language.
        assert_eq!(read("Case(1); Return(kick(2))"), ["kick"]);
    }

    #[test]
    fn a_member_of_a_result_is_one_of_the_chain() {
        assert_eq!(read("Club::sign(id).register(a)"), ["Club.sign Club", "Club.sign().register"]);
        assert_eq!(read("sign(id).train().play()"), ["sign().train", "sign().train().play", "sign"]);
    }
}
