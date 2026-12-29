//! The languages that are read, and a reader of their files.

use file_core::{read, File, FrameworkHints, Spec, Written};

use crate::Done;

/// The languages by the number a file is asked for with.
pub fn languages() -> impl Iterator<Item = (&'static str, &'static Spec)> {
    file_stylesheet::LANGUAGES.into_iter()
}

/// Reads files one after the other.
#[derive(Default)]
pub struct Reader {
    hints: FrameworkHints,
    written: Written,
}

impl Reader {
    /// Takes the packages that tell of a framework, and names the languages that are read, each on a line.
    pub fn begin(&mut self, hints: &str) -> Done<String> {
        self.hints = FrameworkHints::read(hints)?;
        Ok(languages().map(|(name, _)| name).collect::<Vec<_>>().join("\n"))
    }

    /// Reads a file of the language with this number. The input is its path, the part of the project it lies in, the
    /// folders that are declared test code, each on a line, and the text of the file, with a NUL between them.
    pub fn read(&mut self, language: usize, input: &str) -> Done<()> {
        let (language, spec) = languages().nth(language).ok_or_else(|| format!("there is no language {language}"))?;
        let mut parts = input.splitn(4, '\0');
        let (Some(path), Some(project), Some(directories), Some(text)) = (parts.next(), parts.next(), parts.next(), parts.next()) else {
            return Err("the file has no path, project, folders and text".to_string());
        };
        #[cfg(feature = "faults")]
        fault(path);
        let test_directories: Vec<&str> = directories.split('\n').filter(|folder| !folder.is_empty()).collect();
        self.written = read(&File { text, path, language, project, test_directories: &test_directories }, spec, &self.hints);
        Ok(())
    }

    /// Gives imports of the file that was read another source. The input is the number of each and its source, with a NUL
    /// behind each of the two.
    pub fn rewrite(&mut self, input: &str) -> Done<()> {
        let mut sources = Vec::new();
        let mut parts = input.split_terminator('\0');
        while let Some(number) = parts.next() {
            let source = parts.next().ok_or("an import has no source")?;
            sources.push((number.parse().map_err(|why| format!("{number:?} is no number: {why}"))?, source));
        }
        self.written.rewrite(&sources)
    }

    /// Lays the JSON out with a value on each line.
    pub fn indent(&mut self) {
        self.written.indent();
    }

    /// The JSON of the file that was read last.
    pub fn json(&self) -> &str {
        &self.written.json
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
    fn a_file_is_read_and_an_import_gets_another_source() {
        let mut reader = Reader::default();
        assert_eq!(reader.begin("league/kit\tleague\n").unwrap(), "scss\nsass\nless");
        reader.read(0, "a.scss\0root\0\0@use 'league/kit';\n@import 'club';\n@mixin lap($a) { @include kit.goal; }").unwrap();
        let first = reader.json().to_string();
        assert!(first.contains(r#""source":"./league/kit","specifiers":["kit"],"isDefault":false"#), "{first}");
        reader.rewrite("0\0src/\"kit\x001\0\0").unwrap();
        let json = reader.json();
        assert!(
            json.contains(r#""source":"src/\"kit","specifiers":["kit"],"isDefault":false,"isNamespace":false,"isType":false,"line":1,"rewritten":true}"#),
            "{json}"
        );
        assert!(json.ends_with(r#","extractorWarnings":[{"field":"imports[1].source","message":"empty import source"}]}"#), "{json}");
        assert!(reader.rewrite("0\0x\0").is_err(), "a file is changed once");
    }

    #[test]
    fn what_cannot_be_read_is_an_error() {
        let mut reader = Reader::default();
        assert!(reader.begin("league").is_err());
        assert!(reader.read(99, "\0\0").is_err());
        assert!(reader.read(0, "a.scss").is_err());
        assert!(reader.rewrite("x\0y\0").is_err());
    }
}
