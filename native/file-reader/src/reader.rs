//! The languages that are read, and a reader of their files.

use file_core::{read, Answer, File, FrameworkHints, Spec};

use crate::input::Input;
use crate::Done;

/// The languages by the number a file is asked for with.
pub fn languages() -> impl Iterator<Item = (&'static str, &'static Spec)> {
    let languages = file_stylesheet::LANGUAGES.into_iter().chain(file_graphql::LANGUAGES).chain(file_openapi::LANGUAGES);
    #[cfg(feature = "trial")]
    let languages = languages.chain(crate::trial::LANGUAGES);
    languages
}

/// Reads files one after the other.
#[derive(Default)]
pub struct Reader {
    hints: FrameworkHints,
}

impl Reader {
    /// Takes the packages that tell of a framework, and names the languages that are read, each on a line.
    pub fn begin(&mut self, hints: &str) -> Done<String> {
        self.hints = FrameworkHints::read(hints)?;
        Ok(languages().map(|(name, _)| name).collect::<Vec<_>>().join("\n"))
    }

    /// Reads a file of the language with this number from its [`Input`].
    pub fn read(&self, language: usize, input: &str) -> Done<Answer> {
        let (language, spec) = languages().nth(language).ok_or_else(|| format!("there is no language {language}"))?;
        let Input { path, project, owner, test_directories, other_files, text } = Input::of(input)?;
        let owner = owner.map(|owner| languages().find(|(name, _)| *name == owner).ok_or_else(|| format!("the module reads no {owner}")));
        #[cfg(feature = "faults")]
        fault(path);
        let file = File {
            text,
            path,
            language,
            project,
            test_directories: &test_directories,
            other_files: &other_files,
            owner: owner.transpose()?.map(|(_, spec)| spec),
        };
        Ok(read(&file, spec, &self.hints))
    }
}

#[cfg(feature = "faults")]
#[expect(clippy::empty_loop, reason = "it is to keep the thread")]
fn fault(path: &str) {
    assert!(!path.contains("faults/trap"), "{path} ends the instance");
    if path.contains("faults/stay") {
        loop {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_is_read() {
        let mut reader = Reader::default();
        assert!(reader.begin("league/kit\tleague\n").unwrap().starts_with("scss\nsass\nless\ngraphql"));
        let answer = reader.read(0, "path 6\na.scssproject 4\nroot\n@use 'league/kit';\n@import 'club';\n@mixin lap($a) { @include kit.goal; }").unwrap();
        let Answer::Json(json) = answer else { panic!("a stylesheet is read") };
        assert!(json.contains(r#""source":"./league/kit","specifiers":["kit"],"isDefault":false"#), "{json}");
    }

    #[test]
    fn what_cannot_be_read_is_an_error() {
        let mut reader = Reader::default();
        assert!(reader.begin("league").is_err());
        assert!(reader.read(99, "\n").is_err());
        assert!(reader.read(0, "a.scss").is_err());
        assert!(reader.read(0, "owner 4\nclub\n").is_err());
    }
}
