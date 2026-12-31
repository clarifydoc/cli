//! What the tests of a language use: its JSON of a text, and texts put together at random, to compare code with the pattern
//! it stands for.

use model::Writer;

use crate::{read, write_record, Answer, File, FrameworkHints, Record, Spec};

/// A file of the project `root`.
pub fn file<'a>(language: &'a str, path: &'a str, text: &'a str) -> File<'a> {
    File { text, path, language, project: "root", ..File::default() }
}

/// The JSON of a file `kit` with this text, in one of the languages of a crate. Any other answer is an error.
pub fn json_of(languages: &[(&str, &Spec)], language: &str, text: &str) -> String {
    let (language, spec) = languages.iter().find(|(name, _)| *name == language).expect("the crate reads the language");
    match read(&file(language, "kit", text), spec, &FrameworkHints::default()) {
        Answer::Json(json) => json,
        other => panic!("{other:?}"),
    }
}

/// A record in JSON.
pub fn json(record: &impl Record) -> String {
    Writer::text_of(|out| write_record(out, record))
}

/// The values of a key in the order of the text.
pub fn values(json: &str, key: &str) -> Vec<String> {
    let key = format!("\"{key}\":");
    json.match_indices(&key).map(|(at, _)| json[at + key.len()..].split([',', '}', ']']).next().unwrap().trim_matches('"').to_string()).collect()
}

/// A list of the analysis, as it stands there: up to the one with the name `next`.
pub fn list<'j>(json: &'j str, key: &str, next: &str) -> &'j str {
    let from = json.find(&format!("\"{key}\":")).unwrap();
    &json[from..from + json[from..].find(&format!(",\"{next}\":")).unwrap()]
}

/// Hands over 200,000 texts of `len` pieces each, the same ones every time.
pub fn each_text(pieces: &[&str], len: usize, mut look: impl FnMut(&str)) {
    let mut state = 5u64;
    for _ in 0..200_000 {
        let mut text = String::new();
        for _ in 0..len {
            state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
            text.push_str(pieces[(state >> 33) as usize % pieces.len()]);
        }
        look(&text);
    }
}
