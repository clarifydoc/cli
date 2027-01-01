//! A reader of the files of some languages.

use file_core::{read, Answer, File, FrameworkHints, Spec};

use crate::input::Input;
use crate::Done;

/// A language and what is said of it.
pub type Language = (&'static str, &'static Spec);

/// Reads files one after the other.
pub struct Reader {
    /// By the number a file is asked for with.
    languages: Vec<Known>,
    hints: FrameworkHints,
}

/// A language that the module reads.
struct Known {
    name: &'static str,
    spec: &'static Spec,
    said: Option<Said>,
}

/// What the other side says of the files of a language.
struct Said {
    searched: bool,
    /// Each on a line.
    builtin_types: String,
}

impl Reader {
    pub fn of(languages: impl IntoIterator<Item = Language>) -> Self {
        Reader { languages: languages.into_iter().map(|(name, spec)| Known { name, spec, said: None }).collect(), hints: FrameworkHints::default() }
    }

    /// Takes the packages that tell of a framework, and names the languages that are read, each on a line.
    pub fn begin(&mut self, hints: &str) -> Done<String> {
        self.hints = FrameworkHints::read(hints)?;
        Ok(self.languages.iter().map(|language| language.name).collect::<Vec<_>>().join("\n"))
    }

    /// Takes what the language with this number says of all its files: whether they are searched for what they should not hold,
    /// and the names of types that are none of a project, each on a line.
    pub fn tell(&mut self, language: usize, searched: bool, builtin_types: &str) -> Done<String> {
        let known = self.languages.get_mut(language).ok_or_else(|| no_language(language))?;
        known.said = Some(Said { searched, builtin_types: builtin_types.to_string() });
        Ok(String::new())
    }

    /// Reads a file of the language with this number from its [`Input`].
    pub fn read(&self, language: usize, input: &str) -> Done<Answer> {
        let reads = self.languages.get(language).ok_or_else(|| no_language(language))?;
        let given = Input::of(input)?;
        let (path, owner) = (given.path, given.owner);
        let known = |owner| self.languages.iter().find(|language| language.name == owner).ok_or_else(|| format!("the module reads no {owner}"));
        let owner = owner.map(known).transpose()?;
        let of = owner.unwrap_or(reads);
        let said = of.said.as_ref().ok_or_else(|| format!("nothing was said of the files of {}", of.name))?;
        let builtin_types: Vec<&str> = said.builtin_types.lines().collect();
        #[cfg(feature = "faults")]
        fault(path);
        let file = File {
            text: given.text,
            path,
            language: reads.name,
            project: given.project,
            test_directories: &given.test_directories,
            other_files: &given.other_files,
            owner: owner.map(|owner| owner.spec),
            unsearched: !said.searched,
            builtin_types: &builtin_types,
            renamed: &given.renamed,
            required: &given.required,
            components: &given.components,
            scoped_path: given.scoped_path,
            frameworks: &given.frameworks,
        };
        Ok(read(&file, reads.spec, &self.hints))
    }
}

fn no_language(number: usize) -> String {
    format!("there is no language {number}")
}

#[cfg(feature = "faults")]
#[expect(clippy::empty_loop, reason = "it is to keep the thread")]
fn fault(path: &str) {
    assert!(!path.contains("faults/trap"), "{path} ends the instance");
    if path.contains("faults/stay") {
        loop {}
    }
}
