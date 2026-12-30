//! The files that a program is built with (`include_str!("../data/banner.txt")`).

use std::borrow::Cow;

use file_program::{code_of, EmbeddedFile, Forms, Language};
use js_regex::{js_regex, units};

use crate::Rust;

/// The files that `text` names, the text of a file as it is written.
///
// port: src/extractors/plugins/rust/embedded-files.ts#extractRustEmbeddedFiles@1149e3900915
// port: src/extractors/plugins/rust/embedded-files.ts#MACRO_USE@a7c20d0d4033
// port: src/extractors/plugins/rust/embedded-files.ts#LITERAL_ARG@6a448da59e58
pub fn files<'t>(text: &'t str, written: &'t Forms<'t>) -> Vec<EmbeddedFile<'t>> {
    /// So much is read behind the name of a macro.
    const LONGEST: usize = 600;
    if !text.contains("include") {
        return Vec::new();
    }
    // The lines have no carriage returns.
    let code = if text.len() == written.text.len() { Cow::Borrowed(written.code_text) } else { code_of(text, &Rust::LEXICON).into() };
    let (mut all, mut line, mut read) = (Vec::new(), 1, 0);
    for found in js_regex!(r"\b(include_str|include_bytes|include)[ \t\r\n]*!", "g").match_all(&*code) {
        let name = found.get(1).unwrap_or_default();
        let behind = &text[found.start() + name.len()..];
        let argument = js_regex!(r#"^[ \t\r\n]*![ \t\r\n]*\([ \t\r\n]*"((?:[^"\\\n])+)"[ \t\r\n]*,?[ \t\r\n]*\)"#).exec(behind, 0);
        let Some(argument) = argument.filter(|argument| units(argument.as_str()) <= LONGEST) else { continue };
        let path = argument.get(1).unwrap_or_default();
        // A module that is a file of its own is no such file.
        if name == "include" && js_regex!(r"\.rs$", "i").test(path) {
            continue;
        }
        line += text[read..found.start()].matches('\n').count() as u32;
        read = found.start();
        all.push(EmbeddedFile { path: path.into(), line });
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testkit::with_forms;

    fn told(text: &str) -> Vec<(String, u32)> {
        with_forms(&text.replace("\r\n", "\n"), |forms| files(text, forms).into_iter().map(|file| (file.path.into_owned(), file.line)).collect())
    }

    #[test]
    fn a_macro_takes_a_file_in() {
        let text =
            "// include_str!(\"no.txt\")\r\nconst A: &str = include_str!(\r\n    \"../kits.txt\",\r\n);\r\nstatic B: &[u8] = include_bytes!(\"logo.png\");\r\n";
        assert_eq!(told(text), [("../kits.txt".to_string(), 2), ("logo.png".to_string(), 5)]);
        assert_eq!(told("include!(\"table.inc\"); include!(\"kit.RS\");"), [("table.inc".to_string(), 1)]);
        assert_eq!(told("include_str!(concat!(env!(\"OUT_DIR\"), \"/x\")); let s = \"include_str!\";"), []);
    }
}
