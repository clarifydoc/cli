//! The texts that the constants and variables of a package hold, and the fields that a file fills from the environment. A text
//! made of other names keeps those: `const Clubs = Base + "/clubs"` is `${Base}/clubs`.

use std::borrow::Cow;

use file_core::is_secret_constant;
use js_regex::{dynamic, js_regex, units};
use lookup::{LookupMap, LookupSet};
use model::{is_space, split_top_level, Split, Tail};

use crate::functions::opened;
use crate::scope::{is_name, string_literal};
use crate::text::Text;

/// The names and what each holds.
type Values<'t> = Vec<(Cow<'t, str>, Cow<'t, str>)>;

/// The names and what each holds, without the credentials.
///
// port: src/extractors/plugins/go/module-values.ts#extractGoModuleValues@0aa0b39ca5b8
pub fn values<'t>(text: &Text<'t>) -> Values<'t> {
    let mut all = of_package(text);
    all.extend(of_environment(text));
    all.retain(|(name, value)| !is_secret_constant(name, value));
    all
}

/// The terms of a sum: `a + "b" + ids[i+1]`.
///
// port: src/extractors/plugins/go/module-values.ts#terms@5e3607095f21
pub fn terms(value: &str) -> Vec<&str> {
    split_top_level(value, Split { separator: '+', quotes: "\"`'", escapes: "\"'", trim: true, tail: Tail::Keep, ..Split::default() })
}

/// The lines of the body that a line opens.
fn body<'a>(text: &'a Text, row: usize) -> impl Iterator<Item = usize> + 'a {
    let mut depth = opened(text.raw(row));
    (row + 1..text.count()).take_while(move |row| {
        let is_open = depth > 0;
        depth += opened(text.raw(*row));
        is_open
    })
}

/// The functions that store a variable of the environment where they are told to: `func load(to *string, key string)`.
///
// port: src/extractors/plugins/go/module-values.ts#SETTER_DECL@f7589908daeb
fn setters<'t>(text: &Text<'t>) -> LookupSet<&'t str> {
    let of_row = |row: usize| {
        let line = text.raw(row);
        if !line.starts_with("func") || !line.contains("*string") {
            return None;
        }
        let found = js_regex!(r"^func\s+([A-Za-z_]\w*)\s*\(\s*([A-Za-z_]\w*)\s+\*string\s*,\s*([A-Za-z_]\w*)\s+string\s*\)").exec(line, 0)?;
        let (target, key) = (found.get(2)?, found.get(3)?);
        let read = dynamic(&[r"\bos\.(?:Getenv|LookupEnv)\(\s*", key, r"\s*\)"].concat(), "").ok()?;
        let stored = dynamic(&[r"\*", target, r"\s*="].concat(), "").ok()?;
        let has = |pattern: &js_regex::JsRegex| body(text, row).any(|row| pattern.test(text.raw(row)));
        (has(&read) && has(&stored)).then(|| found.get(1)).flatten()
    };
    (0..text.count()).filter_map(of_row).collect()
}

/// The type of a local variable, as its declaration says it: `club := &Club{`, `new(Club)`, `var club Club`.
///
// port: src/extractors/plugins/go/module-values.ts#LOCAL_TYPE@5325c6c8815a
fn local_type<'t>(text: &Text<'t>, name: &str, row: usize) -> Option<&'t str> {
    let pattern = [r"\b", name, r"\s*:=\s*(?:new\(\s*\*?([A-Za-z_]\w*)\s*\)|&?([A-Za-z_]\w*)\s*\{)|\bvar\s+", name, r"\s+\*?([A-Za-z_]\w*)\b"].concat();
    let declares = dynamic(&pattern, "").ok()?;
    for line in (0..=row).rev().take(200).map(|row| text.raw(row)) {
        if let Some(found) = line.contains(name).then(|| declares.exec(line, 0)).flatten() {
            return found.get(1).or_else(|| found.get(2)).or_else(|| found.get(3));
        }
        if js_regex!(r"^func\b").test(line) {
            break;
        }
    }
    None
}

/// The fields that are given a variable of the environment, each by its type: `Club.address` is `${os.Getenv("CLUB")}`.
///
// port: src/extractors/plugins/go/module-values.ts#envFieldValues@52870f261209
fn of_environment<'t>(text: &Text<'t>) -> Values<'t> {
    let mut all: Values<'t> = Vec::new();
    if !js_regex!(r"\bos\.(?:Getenv|LookupEnv)\(").test(text.forms.text) {
        return all;
    }
    let setters = setters(text);
    let mut places: LookupMap<String, usize> = LookupMap::new();
    let mut bind = |owner: &str, field: &str, variable: &str, row: usize| {
        let Some(of) = local_type(text, owner, row) else { return };
        let (name, value) = ([of, ".", field].concat(), ["${os.Getenv(\"", variable, "\")}"].concat());
        match places.get(&name) {
            Some(place) => all[*place].1 = value.into(),
            None => {
                places.insert(name.clone(), all.len());
                all.push((name.into(), value.into()));
            }
        }
    };
    for row in 0..text.count() {
        let line = text.raw(row);
        if line.contains('&') && !setters.is_empty() {
            for found in js_regex!(r#"\b([A-Za-z_]\w*)\(\s*&([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*,\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)"#, "g").match_all(line) {
                let [setter, owner, field, variable] = [1, 2, 3, 4].map(|group| found.get(group).unwrap_or_default());
                if setters.contains(setter) {
                    bind(owner, field, variable, row);
                }
            }
        }
        if !line.contains("os.Getenv") {
            continue;
        }
        if let Some(found) = js_regex!(r#"^\s*([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*os\.Getenv\(\s*"([A-Za-z_][A-Za-z0-9_]*)"\s*\)\s*$"#).exec(line, 0) {
            let [owner, field, variable] = [1, 2, 3].map(|group| found.get(group).unwrap_or_default());
            bind(owner, field, variable, row);
        }
    }
    all
}

/// The functions that give one text, and besides it only what a name holds: an address with a default.
///
// port: src/extractors/plugins/go/module-values.ts#FUNC_DECL@9309796ce5f0
fn defaults<'t>(text: &Text<'t>) -> LookupMap<&'t str, &'t str> {
    let mut all = LookupMap::new();
    for row in 0..text.count() {
        let line = text.raw(row);
        if !line.starts_with("func") {
            continue;
        }
        let Some(name) = js_regex!(r"^func\s+([A-Za-z_]\w*)\s*\(\s*\)\s*string\s*\{\s*$").first_group(line) else { continue };
        let returned = body(text, row).filter_map(|row| js_regex!(r"^\s*return\s+(.+?)\s*(?:\/\/.*)?$").first_group(text.raw(row)));
        let (literals, others): (Vec<_>, Vec<_>) = returned.partition(|value| string_literal(value).is_some());
        let mut literals = literals.into_iter().filter_map(string_literal);
        if let Some(only) = literals.next().filter(|only| literals.all(|text| text == *only) && others.into_iter().all(is_name)) {
            all.insert(name, only);
        }
    }
    all
}

/// The text that a value has. None where a part of it is neither a text nor a name, and where it can be no address and no
/// name of a channel.
///
// port: src/extractors/plugins/go/module-values.ts#STRING_TERM@a84a1197a73e
// port: src/extractors/plugins/go/module-values.ts#NAME_TERM@f00e69a2e0f4
// port: src/extractors/plugins/go/module-values.ts#KEEP@ee4bf619442b
fn text_of<'t>(value: &'t str, defaults: &LookupMap<&'t str, &'t str>) -> Option<Cow<'t, str>> {
    let held: Cow<str> = if let Some(call) = js_regex!(r"^([A-Za-z_]\w*)\(\s*\)$").first_group(value) {
        defaults.get(call).copied()?.into()
    } else {
        let mut held = Cow::Borrowed("");
        for term in terms(value) {
            if let Some(text) = string_literal(term) {
                held += text;
            } else if js_regex!(r"^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?$").test(term) {
                held.to_mut().push_str(&["${", term, "}"].concat());
            } else {
                return None;
            }
        }
        held
    };
    let is_kept = !held.is_empty() && !held.contains(|c| c == '%' || is_space(c)) && units(&held) <= 200;
    // What another package holds by a name alone may be no text.
    (is_kept && !js_regex!(r"^\$\{\w+\.\w+\}$").test(&*held)).then_some(held)
}

/// What the declarations of a package hold. A name with two texts is left out.
///
// port: src/extractors/plugins/go/module-values.ts#extractPackageValues@d4600bf33205
// port: src/extractors/plugins/go/module-values.ts#SINGLE@cc2a8104f4e5
// port: src/extractors/plugins/go/module-values.ts#IN_BLOCK@f233e15bf63e
// port: src/extractors/plugins/go/module-values.ts#BLOCK_OPEN@4fd18805d7b0
fn of_package<'t>(text: &Text<'t>) -> Values<'t> {
    if !js_regex!(r"^(?:const|var)\b", "m").test(text.forms.text) {
        return Vec::new();
    }
    let defaults = defaults(text);
    let mut all: Vec<(&'t str, Cow<'t, str>, bool)> = Vec::new();
    let mut places: LookupMap<&'t str, usize> = LookupMap::new();
    let (mut depth, mut in_group) = (0, false);
    for row in 0..text.count() {
        let line = text.raw(row);
        if depth == 0 {
            let found = if in_group {
                if js_regex!(r"^\s*\)").test(line) {
                    in_group = false;
                    None
                } else {
                    js_regex!(r"^\s*([A-Za-z_]\w*)(?:\s+string)?\s*=\s*(.+?)\s*(?:\s\/\/.*)?$").exec(line, 0)
                }
            } else if js_regex!(r"^(?:const|var)\s*\(\s*(?:\/\/.*)?$").test(line) {
                in_group = true;
                continue;
            } else {
                js_regex!(r"^(?:const|var)\s+([A-Za-z_]\w*)(?:\s+string)?\s*=\s*(.+?)\s*(?:\s\/\/.*)?$").exec(line, 0)
            };
            let named = found.and_then(|found| Some((found.get(1)?, text_of(found.get(2)?, &defaults)?)));
            if let Some((name, value)) = named {
                match places.get(name) {
                    Some(place) => {
                        let (_, before, is_clear) = &mut all[*place];
                        *is_clear &= *before == value;
                        *before = value;
                    }
                    None => {
                        places.insert(name, all.len());
                        all.push((name, value, true));
                    }
                }
            }
        }
        depth = (depth + opened(line)).max(0);
    }
    all.into_iter().filter(|(.., is_clear)| *is_clear).map(|(name, value, _)| (name.into(), value)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_text;

    fn told(source: &str) -> Vec<String> {
        with_text(source, |text| values(text).iter().map(|(name, value)| [name, "=", value].concat()).collect())
    }

    #[test]
    fn a_sum_has_terms() {
        assert_eq!(terms("a + \"b+\\\"+\" + f(c + d) + `+`"), ["a", "\"b+\\\"+\"", "f(c + d)", "`+`"]);
        assert_eq!(terms("a[i+1] + string('(') + key{b + c}.d"), ["a[i+1]", "string('(')", "key{b + c}.d"]);
        assert_eq!(terms("a +"), ["a", ""]);
    }

    #[test]
    fn a_package_holds_texts() {
        let source = [
            r#"const Base = "/api/v1" // all"#,
            r#"var Clubs string = Base + "/clubs""#,
            "const (",
            r#"	Cup = league.Base + `/cup`"#,
            r#"	Season = "a season""#,
            r#"	Version = league.Version"#,
            r#"	matchToken = "Zx9!qLmw83kd""#,
            r#"	Twice = "a""#,
            ")",
            "var Topic = topic()",
            r#"var Twice = "b""#,
            r#"var Twice = "a""#,
            "func topic() string {",
            "\tif t := os.Getenv(\"TOPIC\"); t != \"\" {",
            "\t\treturn t",
            "\t}",
            "\treturn \"goals\" // else",
            "}",
            "var Clash = clash()",
            "func clash() string {",
            "\treturn f(\"a\")",
            "}",
            "func Kick() {",
            "const Inner = \"/x\"",
            "}",
        ];
        assert_eq!(told(&source.join("\n")), ["Base=/api/v1", "Clubs=${Base}/clubs", "Cup=${league.Base}/cup", "Topic=goals"]);
    }

    #[test]
    fn a_field_is_filled_from_the_environment() {
        let source = [
            "func load(to *string, key string) {",
            "\tvalue := os.Getenv(key)",
            "\t*to = value",
            "}",
            "func main() {",
            "\tclub := new(Club)",
            "\tvar cup *Cup",
            "\tload(&club.address, \"CLUB\")",
            "\tcup.address = os.Getenv(\"CUP\")",
            "\tcar.address = os.Getenv(\"CAR\")",
            "\tkeep(&club.name, \"NAME\")",
            "\tclub.address = os.Getenv(\"CLUB_2\")",
            "}",
        ];
        assert_eq!(told(&source.join("\n")), ["Club.address=${os.Getenv(\"CLUB_2\")}", "Cup.address=${os.Getenv(\"CUP\")}"]);
    }
}
