//! A reader of the files of some languages.

use file_core::{read, Answer, File, FrameworkHints, Spec};

use crate::input::Input;
use crate::Done;

/// A language and what is said of it.
pub type Language = (&'static str, &'static Spec);

/// Reads files one after the other.
pub struct Reader {
    /// By the number a file is asked for with.
    languages: Vec<Language>,
    hints: FrameworkHints,
}

impl Reader {
    pub fn of(languages: impl IntoIterator<Item = Language>) -> Self {
        Reader { languages: languages.into_iter().collect(), hints: FrameworkHints::default() }
    }

    /// Takes the packages that tell of a framework, and names the languages that are read, each on a line.
    pub fn begin(&mut self, hints: &str) -> Done<String> {
        self.hints = FrameworkHints::read(hints)?;
        Ok(self.languages.iter().map(|(name, _)| *name).collect::<Vec<_>>().join("\n"))
    }

    /// Reads a file of the language with this number from its [`Input`].
    pub fn read(&self, language: usize, input: &str) -> Done<Answer> {
        let (language, spec) = *self.languages.get(language).ok_or_else(|| format!("there is no language {language}"))?;
        let Input { path, project, owner, test_directories, other_files, renamed, text } = Input::of(input)?;
        let known = |owner| self.languages.iter().find(|(name, _)| *name == owner).ok_or_else(|| format!("the module reads no {owner}"));
        let owner = owner.map(known).transpose()?.map(|(_, spec)| *spec);
        #[cfg(feature = "faults")]
        fault(path);
        let file = File { text, path, language, project, test_directories: &test_directories, other_files: &other_files, owner, renamed: &renamed };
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
