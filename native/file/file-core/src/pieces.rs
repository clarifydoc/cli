//! What the tests of a language use: its JSON of a text, and texts put together at random, to compare code with the pattern
//! it stands for.

use crate::{read, Answer, File, FrameworkHints, Spec};

/// The JSON of a file `kit` with this text, in one of the languages of a crate. It is an error for it to need another file.
pub fn json_of(languages: &[(&str, &Spec)], language: &str, text: &str) -> String {
    let (language, spec) = languages.iter().find(|(name, _)| *name == language).expect("the crate reads the language");
    let file = File { text, path: "kit", language, project: "root", test_directories: &[], other_files: &[] };
    match read(&file, spec, &FrameworkHints::default()) {
        Answer::Json(json) => json,
        Answer::Asks(paths) => panic!("{paths:?} are asked for"),
    }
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
