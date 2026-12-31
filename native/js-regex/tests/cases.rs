//! The cases of cases.mjs, whose results are JavaScript's own.

use js_regex::{column, mask, masked, offset_of, units, JsRegex, Match, Text};
use serde_json::{json, Value};

const CASES: &str = include_str!("cases.json");

/// A match as JavaScript tells it: its places in UTF-16 units.
fn found(text: &str, m: &Match) -> Value {
    let groups: Vec<_> = (1..=m.group_count()).map(|group| m.get(group)).collect();
    json!({ "at": units(&text[..m.start()]), "end": units(&text[..m.end()]), "groups": groups })
}

fn run(case: &Value, re: &JsRegex) -> Value {
    let text = case["text"].as_str().unwrap();
    let from = case["from"].as_u64().map_or(0, |at| offset_of(text, at as usize).unwrap_or(text.len() + 1));
    match case["op"].as_str().unwrap() {
        "exec" => re.exec(text, from).map_or(Value::Null, |m| found(text, &m)),
        "test" => re.test(text).into(),
        "matchAll" => re.match_all(text).map(|m| found(text, &m)).collect(),
        "replace" => re.replace(text, case["with"].as_str().unwrap()).into(),
        "replaceWith" => {
            let written = |m: &Match| {
                let groups: Vec<_> = (0..=m.group_count()).map(|group| m.get(group).unwrap_or("-")).collect();
                format!("<{}@{}>", groups.join("|"), units(&text[..m.start()]))
            };
            re.replace_with(text, written).into()
        }
        "split" => json!(re.split(text, case["limit"].as_u64().map(|limit| limit as usize))),
        "mask" => masked(text).into(),
        op => panic!("{op}"),
    }
}

/// Every case run on patterns made by `make`, with the answer it ought to give.
fn compare(make: fn(&str, &str) -> Result<JsRegex, js_regex::Error>) {
    let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
    assert!(cases.len() > 100);
    let mut other = Vec::new();
    for case in &cases {
        let (source, flags) = (case["source"].as_str().unwrap(), case["flags"].as_str().unwrap());
        let re = make(source, flags).unwrap_or_else(|e| panic!("/{source}/{flags}: {e}"));
        let expected = case.get("module").unwrap_or(&case["v8"]);
        let given = run(case, &re);
        if given != *expected {
            other.push(format!("{} /{source}/{flags} on {}: {given}, not {expected}", case["op"], case["text"]));
        }
    }
    assert!(other.is_empty(), "{} of {} cases:\n{}", other.len(), cases.len(), other.join("\n"));
}

#[test]
fn every_operation_gives_javascripts_result() {
    compare(JsRegex::new);
}

/// Without this module's own searches: they may only make it faster.
#[test]
fn the_engine_alone_gives_the_same() {
    compare(JsRegex::plain);
}

#[test]
fn a_masked_text_keeps_the_byte_offsets_and_columns_are_counted_on_the_original() {
    let text = "/* 🏆 güzel */ kick(ball)";
    let comment = JsRegex::new(r"/\*[\s\S]*?\*/", "g").unwrap();
    let code = mask(text, comment.match_all(text).map(|m| m.range()));
    let kick = JsRegex::new(r"\bkick\(", "").unwrap().exec(&*code, 0).unwrap();
    assert_eq!(code.len(), text.len());
    assert_eq!(&text[kick.range()], "kick(");
    assert_eq!(column(text, kick.start()), 15);
}

#[test]
fn half_an_emoji_is_one_replacement_character_and_moves_no_column() {
    // What `TextEncoder` writes for "kick('🏆🏆".slice(0, -1) + "'); kick()", where JavaScript has the second call at 13.
    let text = String::from_utf8([b"kick('".as_slice(), "🏆".as_bytes(), &[0xef, 0xbf, 0xbd], b"'); kick()"].concat()).unwrap();
    assert_eq!(text.matches('\u{fffd}').count(), 1);
    let kicks: Vec<_> = JsRegex::new(r"\bkick\(", "g").unwrap().match_all(&*text).map(|m| column(&text, m.start())).collect();
    assert_eq!(kicks, [0, 13]);
    assert_eq!(masked(&text).len(), text.len());
    assert!(JsRegex::new(r"[\ud800-\udfff]", "").map_or(true, |half| !half.test(&*text)));
}

#[test]
fn a_position_inside_a_character_counts_as_the_next_and_one_past_the_end_finds_nothing() {
    let (text, any) = ("é🏆", JsRegex::new(r"[^]", "gy").unwrap());
    let starts: Vec<_> = (0..8).map(|from| any.exec(text, from).map(|m| m.start())).collect();
    assert_eq!(starts, [Some(0), Some(2), Some(2), None, None, None, None, None]);
}

/// The doc of lib.rs names them.
#[test]
fn a_pattern_that_is_not_sure_to_run_as_in_javascript_is_refused() {
    let refused = [
        (r"[\w--\d]", "v"),
        (r"\101", ""),
        (r"\cJ", ""),
        (r"\a", ""),
        (r"\x4", ""),
        (r"\p{L}", ""),
        (r"(car)\2", ""),
        (r"(?i:goal)", ""),
        (r"[\w-x]", ""),
        (r"\ud83d", "i"),
        (r"[^\ud83d]{2}", ""),
        ("🏆+", ""),
        (r"(?:(?:car||bus)?)+?x", ""),
        (r"(\w+\1)+\d", ""),
        (r"(?<own>\w(goal)?\k<own>)", ""),
    ];
    for (source, flags) in refused {
        let error = JsRegex::new(source, flags).unwrap_err().to_string();
        assert!(error.ends_with("write it otherwise"), "/{source}/{flags}: {error}");
    }
    // These are a SyntaxError in JavaScript too, though `regress` takes most of them.
    let wrong = [
        ("(?:car", ""),
        ("car", "gg"),
        ("car", "G"),
        ("car", "x"),
        ("car", "uv"),
        (r"\b+", ""),
        ("^*", ""),
        ("(?<=a)?", ""),
        ("(?=a)*", "u"),
        (r"\u{+61}", "u"),
    ];
    for (source, flags) in wrong {
        assert!(JsRegex::new(source, flags).is_err(), "/{source}/{flags}");
    }
    assert!(!JsRegex::new("(?:car", "").unwrap_err().to_string().contains("otherwise"));
    assert!(JsRegex::new("(?=a)*", "").is_ok());
}

/// A failed try at one place reads no further than the pattern does: were the rest of the text searched, these would
/// read a thousand gigabytes.
#[test]
fn a_failed_sticky_try_does_not_search_the_text() {
    for filler in ["x", "é"] {
        let long = filler.repeat(1 << 20) + "goal";
        let text = Text::new(&long);
        for source in [r"goal", r"(?:goal|own)\b", r"\bgoal", r"[^x]oal", r"(g)o(?=al)", r"goal$", r"\s*goal", r"[\s,]*(?:own|goal)", r"\s+goal"] {
            let re = JsRegex::new(source, "y").unwrap();
            for n in 0..1_000_000 {
                assert!(re.exec(text, n % 1000).is_none(), "{source}");
            }
        }
    }
}

/// A long run of characters outside ASCII is not read again from each of them, and of a file full of comments not all
/// that follows for each comment: both would take minutes here.
#[test]
fn a_search_reads_a_long_text_about_once() {
    let count = |re: &JsRegex, text: &str| re.match_all(text).count();
    let new = |source: &str, flags: &str| JsRegex::new(source, flags).unwrap();
    let (goals, words) = ("gol ağı ".repeat(1 << 17), "мяч ".repeat(1 << 17));
    let run = "ş".repeat(1 << 20);
    assert_eq!(count(&new(r"\s+", "g"), &run), 0);
    assert_eq!(count(&new(r"[\s;]+$", "gm"), &run), 0);
    assert_eq!((count(&new(r"\s+", "g"), &goals), count(&new(r";?\s*$", "g"), &words)), (1 << 18, 2));
    let comments = "/* own goal */ kick();\n/** a car */\n".repeat(1 << 16);
    let parts = "<Car>own goal</caR>\n<bus id='1'>é</Bus>\n".repeat(1 << 16);
    let columns = "striker  own club\n".repeat(1 << 16);
    for make in [JsRegex::new, JsRegex::plain] {
        let lazy = |source: &str, flags: &str| make(source, flags).unwrap();
        assert_eq!(count(&lazy(r"/\*[\s\S]*?\*/|//[^\n]*", "g"), &comments), 1 << 17);
        assert_eq!(count(&lazy(r#"//[^\n]*|/\*[\s\S]*?\*/|"(?:[^"\\]|\\.)*""#, "g"), &comments), 1 << 17);
        assert_eq!(count(&lazy(r"(?:/\*[\s\S]*?\*/\s*)+kick", "g"), &comments), 1 << 16);
        assert_eq!(count(&lazy(r"<(car|bus)\b[^>]*>([\s\S]*?)</\1>", "gi"), &parts), 1 << 17);
        assert_eq!(count(&lazy(r"\S(?:[^\t]+?\S)?(?=\t| {2,}|\n)", "g"), &columns), 1 << 17);
    }
}

/// JavaScript has no limit near this many, and a list of names from a large file can be as long.
#[test]
fn a_choice_can_have_very_many_arms() {
    let names: Vec<_> = (0..30_000).map(|n| format!("CAR_{n}")).collect();
    let re = JsRegex::new(&format!(r"\b(?:{})\b", names.join("|")), "").unwrap();
    assert_eq!(re.exec("CAR_x CAR_30000 CAR_29999;", 0).map(|m| m.range()), Some(16..25));
    let re = JsRegex::new(&format!("(?:(?:{})?,)*(;)", names.join("|")), "i").unwrap();
    assert_eq!(re.exec("car_7,,CAR_29999,;", 0).and_then(|m| m.span(1)), Some(17..18));
}

#[test]
fn a_beginning_is_taken_away() {
    let mark = js_regex::js_regex!(r"^(?:\*|\s)+");
    assert_eq!(["** Club *", "Club *", "**", ""].map(|text| mark.strip_start(text)), ["Club *", "Club *", "", ""]);
}

#[test]
fn the_first_group_that_took_part_is_given() {
    let re = JsRegex::new(r#""([^"]*)"|'([^']*)'|(\w+)"#, "").unwrap();
    let first = |text| re.exec(text, 0).map(|found| (found.first_of(1..=3), found.first_of(1..=2)));
    assert_eq!(["'club'", "club", "\"\""].map(first), [Some((Some("club"), Some("club"))), Some((Some("club"), None)), Some((Some(""), Some("")))]);
}
