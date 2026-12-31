//! The calls that only Rust writes: through a type (`Club::new(`), through a type in angle brackets, and through a path of
//! modules (`league::load(`).

use std::borrow::Cow;
use std::ops::Range;

use file_program::{blanked_text, CallLine, FoundCall, Receiver, CHAIN_END, CHAIN_STEP};
use js_regex::{built, js_regex, JsRegex};
use model::{is_space, trim_start, without_space};

use crate::qualified_self::{blank_turbofish, call_at, is_library_path};

type Add<'a, 't> = dyn FnMut(Range<usize>, FoundCall<'t>) + 'a;

/// Reads the calls of a line, one way to write them after the other. A path has blanks where type arguments stood.
///
// port: src/extractors/plugins/rust/index.ts#rustSpec@bee65107c101
pub fn own_calls<'t>(line: CallLine<'t, '_>, add: &mut Add<'_, 't>) {
    let CallLine { text, code } = line;
    if !code.contains("::") {
        return;
    }
    let through_type = js_regex!(r"(?:(?<![\w:.])((?:[A-Za-z_]\w*\s*::\s*)+))?\b([A-Z]\w*)\s*::\s*([a-zA-Z_]\w*)\s*\(", "g");
    for found in through_type.match_all(code) {
        let part = |group| found.span(group).map_or("", |span| &text[span]);
        let (of, leaf) = (part(2), part(3));
        let path = match without_space(part(1)) {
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
        let (before, leaf) = (without_space(&text[before]), &text[leaf]);
        let call = if before == "self::" {
            FoundCall { name: leaf.into(), leaf: leaf.into(), ..FoundCall::default() }
        } else {
            let keeps_noise = !["std::", "core::", "alloc::"].iter().any(|library| before.starts_with(library));
            FoundCall { name: without_space(whole), leaf: leaf.into(), keeps_noise, ..FoundCall::default() }
        };
        add(found.range(), call);
    }
}

/// A chain begins with a function, with one of a type, or with a member of a value or of an own field.
pub fn chains() -> [&'static JsRegex; 3] {
    // port: src/extractors/plugins/rust/index.ts#RUST_CHAIN_HEAD@3ae20cab1cfa
    const HEAD: &str = r"(?:(?<![\w.:])|(?<=(?<![\w.:])self\.)(?=\w+\.))((?:[A-Z]\w*\s*::\s*|[A-Za-z_]\w*\.)?[A-Za-z_]\w*)";
    [
        built!(JsRegex::new(&[HEAD, CHAIN_STEP, CHAIN_END].concat(), "g")),
        built!(JsRegex::new(&[HEAD, CHAIN_STEP, CHAIN_STEP, CHAIN_END].concat(), "g")),
        built!(JsRegex::new(&[HEAD, CHAIN_STEP, CHAIN_STEP, CHAIN_STEP, CHAIN_END].concat(), "g")),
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
/// `let (a, b)`, `match (a, b)`, `impl Fn(u8)`. So is the `::` that a path begins with. The name that a declaration gives (`fn rest(`) is taken out of the line, and `$`
/// before a metavariable is a part of its name. What `let`, a
/// parameter or an arm takes apart (`State(club): State<Club>`) builds nothing.
///
// port: src/extractors/plugins/rust/lexicon.ts#RUST_CODE@9902ae559626
// port: src/extractors/plugins/rust/lexicon.ts#ROOT_PATH@65b9db4716ca
// port: src/extractors/plugins/rust/lexicon.ts#KEYWORD_PAREN@65be4bd6f753
// port: src/extractors/plugins/rust/lexicon.ts#LET_PATTERN@42f420dba2c7
// port: src/extractors/plugins/rust/lexicon.ts#TAKEN_APART@3c64b63e2ac1
// port: src/extractors/plugins/rust/lexicon.ts#DECLARED_NAME@6781cfba1ccb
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
    if written.contains("::") {
        let root = js_regex!(r"(^|[^\w\s>)\]:]|[=-]>|\s>(?=\s)|:(?=\s)|\b(?:return|break|yield|in|if|while|match|mut)\b)(\s*)::(?=[A-Za-z_$])", "g");
        let ends: Vec<_> = root.match_all(written).map(|found| found.range().end).collect();
        ends.into_iter().for_each(|end| line[end - 2..end].fill(b' '));
        blank_turbofish(line);
    }
    if line.contains(&b'$') {
        let written = std::str::from_utf8(line).unwrap_or_default();
        let signs: Vec<_> = js_regex!(r"\$(?=[A-Za-z_])(?!crate\b)", "g").match_all(written).map(|found| found.start()).collect();
        signs.into_iter().for_each(|at| line[at] = b'_');
    }
    let written = std::str::from_utf8(line).unwrap_or_default();
    let names: Vec<_> = js_regex!(r"\b(fn|struct)(\s+)([A-Za-z_]\w*)(?=\s*\()", "g").match_all(written).filter_map(|found| found.span(3)).collect();
    names.into_iter().for_each(|at| line[at].fill(b';'));
    let written = std::str::from_utf8(line).unwrap_or_default();
    if written.contains("let") {
        cover_listed(line, js_regex!(r"\blet\s[^=;]*=(?!=)", "g"), |_| true);
    }
    cover_each(line, js_regex!(r"\b(?:let|match|in|as|mut|ref|move|unsafe|loop|where|else|dyn|impl|Fn|FnMut|FnOnce)(?=\s*\()", "g"));
    if js_regex!(r"\)\s*(?:[:|=]|if\b)").test(std::str::from_utf8(line).unwrap_or_default()) {
        cover_listed(line, js_regex!(r"\b[A-Z]\w*\s*\((?:[^()]|\([^()]*\))*\)\s*(?::(?!:)|=>|\|(?!\|)|if\b)", "g"), |taken| {
            // No pattern holds a function that is called: `Kit(rank(1)) | Kit(2)` is a value.
            // port: src/extractors/plugins/rust/lexicon.ts#CALLED@60c29d8f8ca4
            !js_regex!(r"\b[a-z_]\w*\s*\(").test(taken)
        });
    }
}

/// Where a function or a type is declared inside of a function.
///
// port: src/extractors/plugins/rust/index.ts#rustSpec@bee65107c101
pub fn own_block(code: &str, from: usize) -> Option<usize> {
    js_regex!(r"\b(?:fn\s+[A-Za-z_]|(?:struct|enum|trait)\s+[A-Z])").exec(code, from).map(|found| found.start())
}

/// Takes the names before a list out of what a pattern matches, where that is one that builds nothing.
///
// port: src/extractors/plugins/rust/lexicon.ts#withoutNames@166aacba5475
fn cover_listed(line: &mut [u8], pattern: &JsRegex, builds_nothing: impl Fn(&str) -> bool) {
    let written = std::str::from_utf8(line).unwrap_or_default();
    let mut names: Vec<Range<usize>> = Vec::new();
    for found in pattern.match_all(written).filter(|found| builds_nothing(found.as_str())) {
        let listed = js_regex!(r"[A-Za-z_]\w*(?=\s*\()", "g").match_all(found.as_str());
        names.extend(listed.map(|name| found.start() + name.start()..found.start() + name.start() + name.as_str().len()));
    }
    names.into_iter().for_each(|at| line[at].fill(b';'));
}

fn cover_each(line: &mut [u8], pattern: &JsRegex) {
    let written = std::str::from_utf8(line).unwrap_or_default();
    let words: Vec<_> = pattern.match_all(written).map(|found| found.range()).collect();
    words.into_iter().for_each(|at| line[at].fill(b';'));
}

#[cfg(test)]
mod tests {
    use crate::testkit::with_forms;
    use crate::Rust;

    /// The calls of a line, each with what is known of its receiver.
    fn read(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let calls = file_program::calls_in::<Rust>(&|row| forms.call_line(row), None, 0..forms.count());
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

    /// The calls of a line, each with its place.
    fn placed(text: &str) -> Vec<String> {
        with_forms(text, |forms| {
            let calls = file_program::calls_in::<Rust>(&|row| forms.call_line(row), None, 0..forms.count());
            calls.iter().map(|call| format!("{} {}:{}", call.name, call.line, call.column)).collect()
        })
    }

    #[test]
    fn a_member_on_a_line_of_its_own_goes_on_with_the_chain() {
        assert_eq!(
            placed("club.keep()\n  // the coach\n\n  .train(3)\n  .rest();"),
            ["club.keep().train 1:0", "club.keep().train().rest 1:0", "club.keep 1:0"]
        );
        assert_eq!(placed("club\n  .train(warm(1).up());\nclub.\n  rest();"), ["warm().up 2:9", "club.train 1:0", "warm 2:9", "club.rest 3:0"]);
        assert_eq!(placed("self.squad\n  .find(1)\n  .kick();"), ["squad.find().kick 1:5", "squad.find 1:5"]);
    }

    #[test]
    fn a_member_of_what_has_no_name_is_no_function() {
        assert_eq!(read("self.0.shoot(); gate()?.lift(1); \"lap\".trimmed(); match club { _ => 1 }.odd();\nclub.squad[0]\n  .head();"), ["gate"]);
        // A range selects no member.
        assert_eq!(read("for i in 0..total(3) { let k = Kit { ..spare(4) }; }"), ["total", "spare"]);
    }

    #[test]
    fn a_member_of_a_literal_is_one_of_its_type() {
        assert_eq!(read("league::Club { goals: 1 }.kick();\nKit {\n  size: Size { of: 3 },\n}\n.wash();"), ["Club.kick Club", "Kit.wash Kit"]);
    }

    #[test]
    fn what_a_declaration_names_is_not_called() {
        assert_eq!(read("fn lift(cup: Cup) { polish(cup) }\nstruct Cup(u32);"), ["polish"]);
        for (line, at) in [("    fn lift(cup: Cup) {", Some(4)), ("pub struct Cup {", Some(4)), ("enum Card {", Some(0)), ("let trait_of = kick();", None)] {
            assert_eq!(super::own_block(line, 0), at, "{line}");
        }
    }

    #[test]
    fn a_pattern_a_string_and_the_end_of_a_path_call_nothing() {
        assert_eq!(read("let Lineup(home, away) = pick(1);\nif let Some(Cup(year)) = won() { polish(year); }"), ["pick", "won", "polish"]);
        assert_eq!(
            read("match card { Red(n) | Card::Blue(n) => show(n), Red(n) if n > 1 => {} }\nroutes(|Path(id): Path<u32>| kick(id));"),
            ["show", "routes", "kick"]
        );
        assert_eq!(
            read("for i in (0..goals(3)).rev() {}\nrun(\"select count(*) from squad(1) ${bench(2)}\");\nrest(&laps[..cup::rounds(1)]);"),
            ["goals", "run", "rest"]
        );
    }

    #[test]
    fn a_path_from_the_root_is_named_without_its_first_sign() {
        assert_eq!(
            placed("{ ::rank(1); }\nx(&mut ::league::cup::draw(1), a > ::cup::laps());\nmatch a { _ => ::squad::read(&a) }\n::league::Club::sign(1);\nreturn ::league::rest(2);"),
            ["rank 1:4", "league::cup::draw 2:9", "cup::laps 2:37", "x 2:0", "squad::read 3:17", "Club.sign 4:2", "league::rest 5:9"]
        );
        assert_eq!(read("Vec<Kit>::wash(1); (a)::rest(2);"), [""; 0]);
    }

    #[test]
    fn type_arguments_may_have_brackets() {
        assert_eq!(
            read("HashMap::<u8, Vec<(u8, u8)>>::with_capacity(1);\nSquad::<fn(\u{e9}) -> u8>::fresh();\npick::<(u8, u8)>(1); pick::<a"),
            ["HashMap.with_capacity HashMap", "Squad.fresh Squad", "pick"]
        );
    }

    #[test]
    fn a_value_with_a_call_in_it_is_no_pattern() {
        assert_eq!(
            read("let f = Kit(rank(1)) | Kit(2); keep(Cup(total(1)) | Cup(2));\nmatch a { Card(Red(n)) | Card(ref (n)) => show(n), _ => {} }"),
            ["Kit", "rank", "keep", "Cup", "total", "show"]
        );
    }

    #[test]
    fn the_calls_go_on_behind_what_is_declared_in_a_body() {
        let text = "fn play() {
    fn quick() -> u8 { lap(1) } rank(1);
    struct Cup { goals: u8 } total(2); struct Card(u8); fn slow<F>(f: F) where F: Fn(u8) -> u8 {
        lap(2)
    } fn calm() {
        lap(3)
    } finish(3);
    keep(4);
}
fn rest() {
    lap(); fn open(
    lap(5)
}";
        let calls = |name: &str| {
            crate::testkit::with_classes(text, |_, functions| {
                let function = functions.iter().find(|function| function.name == name).unwrap();
                function.calls.iter().map(|call| format!("{} {}:{}", call.name, call.line, call.column)).collect::<Vec<_>>()
            })
        };
        assert_eq!(calls("play"), ["rank 2:32", "total 3:29", "finish 7:6", "keep 8:4"]);
        assert_eq!(calls("rest"), ["lap 11:4"]);
    }

    #[test]
    fn a_metavariable_is_a_name() {
        assert_eq!(read("$club.sleep(); $crate::league::pause();"), ["crate::league::pause", "_club.sleep"]);
    }

    #[test]
    fn a_member_of_a_result_is_one_of_the_chain() {
        assert_eq!(read("Club::sign(id).register(a)"), ["Club.sign Club", "Club.sign().register"]);
        assert_eq!(read("sign(id).train().play()"), ["sign().train", "sign().train().play", "sign"]);
    }
}
