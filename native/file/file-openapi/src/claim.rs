//! Whether a file is a description of an interface. Most files with these endings are none, so this is asked far more often
//! than anything else here.

use std::sync::LazyLock;

use file_core::{Claim, File};
use js_regex::{js_regex, offset_of, Needles, Text};
use model::{is_word, trim_end, trim_start, LINE_ENDS};

/// What a file describes, by what it says of itself.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Described {
    /// Requests and their answers: OpenAPI, or Swagger before it.
    Requests,
    /// The channels of a message bus: AsyncAPI.
    Channels,
    /// One schema that other files refer to.
    Schema,
}

/// So much of a file is read first, in UTF-16 units. It answers for nearly every one.
const HEAD: usize = 8192;

/// The head of a text and, where there is more, the whole text.
fn head(text: &str) -> (&str, Option<&str>) {
    let end = if text.len() <= HEAD { None } else { offset_of(text, HEAD) };
    match end {
        Some(end) if end < text.len() => (&text[..end], Some(text)),
        _ => (text, None),
    }
}

/// What the file describes, or nothing.
// port: src/extractors/plugins/openapi/meta.ts#openapiMeta.preprocess@0a67e6f39350
pub fn described(text: &str, path: &str) -> Option<Described> {
    if describes_requests(text) {
        Some(Described::Requests)
    } else if describes_channels(text) {
        Some(Described::Channels)
    } else if is_schema(text, path) {
        Some(Described::Schema)
    } else {
        None
    }
}

/// The words of which a text in YAML has one, or a text in JSON, where it describes anything that is read.
struct Words {
    yaml: Needles,
    json: Needles,
}

static WORDS: LazyLock<Words> = LazyLock::new(|| {
    let needles = |words: &[&str]| Needles::new(words.iter().map(|word| word.as_bytes().into()).collect(), false);
    Words {
        yaml: needles(&["openapi", "swagger", "asyncapi", "dapr.io/", "\ntype", "\rtype", "\u{2028}type", "\u{2029}type"]),
        json: needles(&["\"openapi\"", "\"swagger\"", "\"asyncapi\""]),
    }
});

/// Whether the text can be one that is read: one search of it instead of one for each pattern. Most texts end here.
fn may_describe(text: &str, path: &str) -> bool {
    let has = |words: &Needles| words.find(text.as_bytes(), 0).is_some();
    let json = trim_start(text).starts_with('{');
    if json && has(&WORDS.json) {
        return true;
    }
    // In JSON the last two ask for the ending of YAML, and a text that begins with 8192 blanks is not taken for JSON.
    let is_yaml = !json || is_yaml(path) || !text.as_bytes()[..text.len().min(HEAD)].contains(&b'{');
    is_yaml && (text.starts_with("type") || has(&WORDS.yaml))
}

pub fn claim(file: &File) -> Claim {
    let described = if may_describe(file.text, file.path) { described(file.text, file.path) } else { return refused() };
    match described {
        Some(Described::Requests | Described::Channels) => Claim::Read,
        _ if subscribes(file) => Claim::ReadAs("serverless".to_string()),
        Some(Described::Schema) => Claim::Read,
        None => refused(),
    }
}

fn refused() -> Claim {
    Claim::Refused("not an OpenAPI/Swagger document".to_string())
}

// port: src/extractors/plugins/openapi/meta.ts#isOpenApiDocument@9f370af05366
fn describes_requests(text: &str) -> bool {
    let (head, whole) = head(text);
    let head = Text::new(head);
    if js_regex!(r"^\s*\{").test(head) {
        js_regex!(r#""(openapi|swagger)"\s*:\s*"\d"#).test(head) || whole.is_some_and(has_version)
    } else {
        js_regex!(r#"^[^\S\r\n\u2028\u2029]*(openapi|swagger)\s*:\s*["']?\d"#, "m").test(head)
            || whole.is_some_and(|text| js_regex!(r#"^(?:openapi|swagger)\s*:\s*["']?\d"#, "m").test(text))
    }
}

/// Whether the object that a text in JSON is has a version among its own keys.
// port: src/extractors/plugins/openapi/meta.ts#jsonHasTopLevelVersion@967da26cd798
fn has_version(text: &str) -> bool {
    if !js_regex!(r#""(openapi|swagger)"\s*:\s*"\d"#).test(text) {
        return false;
    }
    let bytes = text.as_bytes();
    let mut depth = 0i64;
    let mut at = 0;
    while at < bytes.len() {
        match bytes[at] {
            b'"' => {
                let start = at + 1;
                at = start;
                while at < bytes.len() && bytes[at] != b'"' {
                    at += if bytes[at] == b'\\' { 2 } else { 1 };
                }
                if depth == 1 && matches!(bytes.get(start..at), Some(b"openapi" | b"swagger")) && at < bytes.len() {
                    let behind = &text[at + 1..];
                    let behind = offset_of(behind, 63).map_or(behind, |end| &behind[..end]);
                    if js_regex!(r#"^\s*:\s*"\d"#).test(behind) {
                        return true;
                    }
                }
            }
            b'{' | b'[' => depth += 1,
            b'}' | b']' => depth -= 1,
            _ => {}
        }
        at += 1;
    }
    false
}

// port: src/extractors/plugins/openapi/asyncapi.ts#isAsyncApiDocument@450683e07fda
fn describes_channels(text: &str) -> bool {
    let (head, whole) = head(text);
    if js_regex!(r"^\s*\{").test(head) {
        return js_regex!(r#""asyncapi"\s*:\s*"\d"#).test(head);
    }
    let version = js_regex!(r#"^asyncapi\s*:\s*["']?\d"#, "m");
    version.test(head) || whole.is_some_and(|text| version.test(text))
}

/// A resource of Kubernetes that has Dapr send what a topic holds. It is read with the other descriptions of what runs where.
fn subscribes(file: &File) -> bool {
    is_yaml(file.path) && states_subscription(file.text)
}

/// Whether one line has the version of Dapr and another says that it is a subscription, whichever comes first. The first of
/// the one is enough to look for the other behind it, so the text is gone through once or twice, however often it has either.
// port: src/extractors/plugins/serverless/dapr.ts#DAPR_SUBSCRIPTION_RE@a30a9e1549e7
fn states_subscription(text: &str) -> bool {
    let version = |from| behind_line(text, from, "apiVersion", "dapr.io/");
    let kind = |from| behind_line(text, from, "kind", "Subscription");
    let Some(behind) = version(0) else { return false };
    kind(behind).is_some() || kind(0).and_then(version).is_some()
}

/// Where the value ends in the first line from `from` on that gives `key` a value beginning with the word `value`.
fn behind_line(text: &str, from: usize, key: &str, value: &str) -> Option<usize> {
    text[from..].match_indices(key).find_map(|(at, _)| {
        let at = from + at;
        let start = from + trim_end(&text[from..at]).len();
        if start > 0 && !text[start..at].contains(LINE_ENDS) {
            return None;
        }
        let given = trim_start(trim_start(&text[at + key.len()..]).strip_prefix(':')?);
        let behind = given.strip_prefix(['"', '\'']).unwrap_or(given).strip_prefix(value)?;
        let is_whole = !value.ends_with(is_word) || !behind.starts_with(is_word);
        is_whole.then(|| text.len() - behind.len())
    })
}

fn is_yaml(path: &str) -> bool {
    js_regex!(r"\.ya?ml$", "i").test(path)
}

/// Whether a file in YAML is one schema: an object with properties or parts, or a text or number with its values.
// port: src/extractors/plugins/openapi/meta.ts#isSchemaFragment@d43328ededae
fn is_schema(text: &str, path: &str) -> bool {
    if !is_yaml(path) {
        return false;
    }
    let text = Text::new(text);
    let Some(kind) = js_regex!(r#"^type\s*:\s*["']?(object|string|integer)["']?\s*$"#, "m").first_group(text) else { return false };
    let Some(body) = js_regex!(r"^(?:properties|allOf|oneOf|anyOf|enum)\s*:", "m").exec(text, 0) else { return false };
    (kind == "object") != body.as_str().starts_with("enum")
}

#[cfg(test)]
mod tests {
    use file_core::pieces::each_text;

    use super::*;

    fn ask(text: &str, path: &str) -> Claim {
        claim(&File { text, path, language: "openapi", project: "root", test_directories: &[], other_files: &[], owner: None })
    }

    fn is_read(text: &str) -> bool {
        ask(text, "league.yml") == Claim::Read
    }

    #[test]
    fn a_document_says_what_it_is() {
        for read in [
            "openapi: 3.0.0",
            "# the league\n  swagger : '2.0'",
            "\r\nopenapi: \"3.1.0\"",
            "\u{feff}{ \"swagger\": \"2.0\" }",
            "asyncapi: 2.6.0",
            "{ \"asyncapi\": \"3.0.0\" }",
            "type: object\nproperties:\n  name: { type: string }",
            "enum: [left, right]\ntype: 'string'  \n",
        ] {
            assert!(is_read(read), "{read}");
        }
        for refused in [
            "",
            "openapi: yes",
            "- openapi: 3.0.0",
            "{ \"openapi\": 3 }",
            "{ openapi: \"3.0.0\" }",
            "  asyncapi: 2.6.0",
            "type: object",
            "type: object\nenum: [a]",
            "type: string\nproperties:",
            "type: number\nenum: [1]",
        ] {
            assert_eq!(ask(refused, "league.yml"), refused_as_none(), "{refused}");
        }
        // A schema of its own is one in YAML only.
        assert_eq!(ask("type: object\nproperties:", "a/club.YAML"), Claim::Read);
        assert_eq!(ask("type: object\nproperties:", "a/club.json"), refused_as_none());
    }

    fn refused_as_none() -> Claim {
        Claim::Refused("not an OpenAPI/Swagger document".to_string())
    }

    #[test]
    fn a_long_document_says_it_anywhere() {
        let of = |blanks: usize, text: &str| format!("{}{text}", " ".repeat(blanks));
        // The version stands behind the head: only at the start of a line, or as a key of the object itself.
        let lines = "a: \u{1f3c6}\n".repeat(3000);
        assert!(is_read(&format!("{lines}openapi: 3.0.0")) && is_read(&format!("{lines}asyncapi: 3.0.0")));
        assert!(!is_read(&format!("{lines}  openapi: 3.0.0")));
        let clubs = format!("{{ \"clubs\": [{}{{}}], ", "{ \"swagger\": \"2.0\", \"a\": \"}\\\"\" }, ".repeat(400));
        assert!(!is_read(&format!("{} }}", clubs.replace("swagger", "Swagger"))));
        assert!(is_read(&format!("{} \"openapi\" : \"3.0.0\" }}", clubs.replace("swagger", "Swagger"))));
        let far = |of: &str| format!("{{ \"a\": [{}], {of} }}", "0, ".repeat(3000));
        assert!(is_read(&far("\"openapi\": \"3.0.0\"")) && !is_read(&far("\"b\": { \"openapi\": \"3.0.0\" }")));
        assert!(!is_read(&far("\"asyncapi\": \"3.0.0\"")), "the bus counterpart is looked for in the head alone");
        // So many blanks stand between the key and its value.
        let apart = |blanks| far(&format!("\"openapi\"{}: \"3\"", " ".repeat(blanks)));
        assert!(is_read(&apart(59)) && !is_read(&apart(60)));
        // The brace is in the head, or the text is none in JSON.
        let brace = |blanks| of(blanks, "{ \"openapi\": \"3.0.0\" }");
        assert!(is_read(&brace(8191)) && !is_read(&brace(8192)));
        assert!(is_read(&format!("{}{}", "\u{2003}".repeat(8191), "{ \"openapi\": \"3\" }")));
    }

    #[test]
    fn a_subscription_is_handed_on() {
        let subscription = "apiVersion: dapr.io/v1alpha1\nkind: Subscription\nspec:\n  topic: goals\n";
        let handed = Claim::ReadAs("serverless".to_string());
        assert_eq!(ask(subscription, "a/goals.yaml"), handed);
        assert_eq!(ask("kind: \"Subscription\"\n---\n  apiVersion: 'dapr.io/v2'", "goals.yml"), handed);
        assert_eq!(ask(&format!("{subscription}type: object\nproperties:"), "goals.yml"), handed);
        assert_eq!(ask(&format!("{subscription}openapi: 3.0.0"), "goals.yml"), Claim::Read);
        assert_eq!(ask(subscription, "goals.json"), refused_as_none());
        assert_eq!(ask("apiVersion: dapr.io/v1\nkind: Component", "goals.yml"), refused_as_none());
    }

    #[test]
    fn a_subscription_is_found_as_the_pattern_finds_it() {
        const PIECES: [&str; 20] = [
            "apiVersion: dapr.io/",
            "apiVersion: dapr.io/",
            "kind: Subscription",
            "kind: Subscription",
            "apiVersion",
            "kind",
            ":",
            "\"",
            "'",
            "dapr.io/",
            "Subscription",
            "\n",
            "\n",
            "\r",
            "\u{2028}",
            " ",
            "\u{feff}",
            "s",
            "_",
            "é",
        ];
        let pattern = js_regex!(
            r#"^\s*apiVersion\s*:\s*["']?dapr\.io\/[\s\S]*?^\s*kind\s*:\s*["']?Subscription\b|^\s*kind\s*:\s*["']?Subscription\b[\s\S]*?^\s*apiVersion\s*:\s*["']?dapr\.io\/"#,
            "m"
        );
        for len in [4, 8, 14] {
            let mut some = 0;
            each_text(&PIECES, len, |text| {
                let states = states_subscription(text);
                some += usize::from(states);
                assert_eq!(states, pattern.test(text), "{text:?}");
            });
            assert!(some > 500, "{some}");
        }
    }

    #[test]
    fn the_first_search_passes_all_that_is_read() {
        const YAML: [&str; 18] = [
            "openapi",
            "swagger",
            "asyncapi",
            ": 3",
            ": '3",
            " :\"2",
            "\n",
            "\r",
            "\u{2028}",
            "\u{2029}",
            " ",
            "\u{feff}",
            "type: object",
            "type : 'string'",
            "enum:",
            "allOf:",
            "apiVersion: dapr.io/",
            "kind: Subscription",
        ];
        const JSON: [&str; 14] = ["{", "{", "}", "[", "\"openapi\"", "\"swagger\"", "\"asyncapi\"", ":\"3\"", " : \"2", ",", "\"", "\\", "\n", "openapi: 3"];
        for pieces in [&YAML[..], &JSON] {
            let mut some = 0;
            each_text(pieces, 6, |text| {
                for path in ["kit.yml", "kit.json"] {
                    let file = File { text, path, language: "openapi", project: "root", test_directories: &[], other_files: &[], owner: None };
                    let read = described(text, path).is_some() || subscribes(&file);
                    some += usize::from(read);
                    assert!(!read || may_describe(text, path), "{text:?}");
                }
            });
            assert!(some > 10_000, "{some}");
        }
    }
}
