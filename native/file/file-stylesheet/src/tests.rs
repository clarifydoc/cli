//! Each language with the forms that it writes, and what is read of them.

use file_core::{read, File, FrameworkHints, Spec};

fn json(language: &str, text: &str) -> String {
    let (language, spec): (&str, &Spec) = super::LANGUAGES.into_iter().find(|(name, _)| *name == language).unwrap();
    read(&File { text, path: "kit", language, project: "root", test_directories: &[] }, spec, &FrameworkHints::default()).json
}

/// The values of a key in the order of the text.
fn values(json: &str, key: &str) -> Vec<String> {
    let key = format!("\"{key}\":");
    json.match_indices(&key).map(|(at, _)| json[at + key.len()..].split([',', '}', ']']).next().unwrap().trim_matches('"').to_string()).collect()
}

fn calls(json: &str) -> Vec<String> {
    json.split("\"calls\":[").skip(1).flat_map(|part| values(part.split(']').next().unwrap(), "name")).collect()
}

#[test]
fn scss_is_read() {
    let json = json("scss", "@use '../theme/_colors' as c;\n@forward \"~kit/away\";\n@use 'sass:math';\n@import 'club', 'goal';\n@mixin lap($a, $b: rgba(0, 0, 0, .5), $c...) { @include c.shade; }\n.a { width: c.wide(2) + math.div(1, 2) + Kit.map(1) + RGB(1); }");
    assert_eq!(values(&json, "source"), ["../theme/_colors", "kit/away", "./club"]);
    assert!(json.contains(r#""specifiers":["c"]"#) && json.contains(r#""specifiers":["away"]"#) && json.contains(r#""specifiers":[]"#), "{json}");
    assert_eq!(calls(&json), ["c.wide", "Kit.map", "c.shade"]);
    assert!(json.contains(r#""params":[{"name":"a","type":null,"defaultValue":null},{"name":"b","type":null,"defaultValue":"rgba(0, 0, 0, .5)"},{"name":"c","type":null,"defaultValue":null}]"#), "{json}");
    assert_eq!(values(&json, "typeName"), ["Kit"]);
}

#[test]
fn the_indented_syntax_is_read() {
    let json = json("sass", "@import club\n@use kit/_away.sass\n=lap($a)\n  +goal(1)\n  #header\n    @include kit.shade\n\n.a\n  +kit.home");
    assert_eq!(values(&json, "source"), ["./club", "./kit/_away.sass"]);
    assert!(json.contains(r#""specifiers":["away"]"#), "{json}");
    assert_eq!(calls(&json), ["kit.home", "goal", "kit.shade"]);
    assert_eq!(values(&json, "endLine"), ["1", "6", "6"]);
}

#[test]
fn less_is_read() {
    let json = json("less", "@import (reference, less) \"club\";\n@import 'kit.css';\n.lap(@a: 1, 2; @b) when (iscolor(@a)) {\n .goal(red) !important;\n}\n#league > .kit();\n.a { .b; }");
    assert_eq!(values(&json, "source"), ["./club.less"]);
    assert_eq!(calls(&json), ["league.kit", "goal"]);
    assert!(json.contains(r#""params":[{"name":"a","type":null,"defaultValue":"1, 2"},{"name":"b""#), "{json}");
}
