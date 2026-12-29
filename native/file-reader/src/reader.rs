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

    /// Reads a file of the language with this number. The input is a list ([`unpack`]) of its path, the part of the project
    /// it lies in and the folders that are declared test code, and behind the list the text of the file.
    pub fn read(&mut self, language: usize, input: &str) -> Done<()> {
        let (language, spec) = languages().nth(language).ok_or_else(|| format!("there is no language {language}"))?;
        let (parts, text) = unpack(input).ok_or("the file has no list before its text")?;
        let [path, project, test_directories @ ..] = parts.as_slice() else {
            return Err("the file has no path and project".to_string());
        };
        #[cfg(feature = "faults")]
        fault(path);
        self.written = read(&File { text, path, language, project, test_directories }, spec, &self.hints);
        Ok(())
    }

    /// Gives imports of the file that was read another source. The input is a list ([`unpack`]) of the number of each and,
    /// behind it, its source.
    pub fn rewrite(&mut self, input: &str) -> Done<()> {
        let (parts, _) = unpack(input).ok_or("the sources are no list")?;
        let pairs = parts.chunks(2).map(|pair| match pair {
            [number, source] => Ok((number.parse().map_err(|why| format!("{number:?} is no number: {why}"))?, *source)),
            _ => Err("an import has no source".to_string()),
        });
        self.written.rewrite(&pairs.collect::<Done<Vec<_>>>()?)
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

/// The texts of a list, and what stands behind it. The number of the texts comes first, then each behind its length in
/// bytes, and a line feed ends every number: no sign inside a text means anything.
fn unpack(input: &str) -> Option<(Vec<&str>, &str)> {
    let (count, mut rest) = input.split_once('\n')?;
    let mut texts = Vec::new();
    for _ in 0..count.parse().ok()? {
        let (length, from) = rest.split_once('\n')?;
        let (text, behind) = from.split_at_checked(length.parse().ok()?)?;
        texts.push(text);
        rest = behind;
    }
    Some((texts, rest))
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
        reader.read(0, "2\n6\na.scss4\nroot@use 'league/kit';\n@import 'club';\n@mixin lap($a) { @include kit.goal; }").unwrap();
        let first = reader.json().to_string();
        assert!(first.contains(r#""source":"./league/kit","specifiers":["kit"],"isDefault":false"#), "{first}");
        reader.rewrite("4\n1\n08\nsrc/\"kit1\n10\n").unwrap();
        let json = reader.json();
        assert!(
            json.contains(r#""source":"src/\"kit","specifiers":["kit"],"isDefault":false,"isNamespace":false,"isType":false,"line":1,"rewritten":true}"#),
            "{json}"
        );
        assert!(json.ends_with(r#","extractorWarnings":[{"field":"imports[1].source","message":"empty import source"}]}"#), "{json}");
        assert!(reader.rewrite("2\n1\n01\nx").is_err(), "a file is changed once");
    }

    #[test]
    fn a_list_takes_any_sign() {
        assert_eq!(unpack("4\n3\na\0b3\nc\nd0\n2\n\u{e9}5\n@use"), Some((vec!["a\0b", "c\nd", "", "\u{e9}"], "5\n@use")));
        assert_eq!(unpack("0\n"), Some((vec![], "")));
        for wrong in ["", "1", "x\n", "1\n", "1\n9\na", "1\n1\n\u{e9}", "2\n1\na"] {
            assert_eq!(unpack(wrong), None, "{wrong:?}");
        }
    }

    #[test]
    fn what_cannot_be_read_is_an_error() {
        let mut reader = Reader::default();
        assert!(reader.begin("league").is_err());
        assert!(reader.read(99, "2\n0\n0\n").is_err());
        for input in ["a.scss", "1\n6\na.scss"] {
            assert!(reader.read(0, input).is_err(), "{input:?}");
        }
        for sources in ["x", "2\n1\nx1\ny", "1\n1\n0"] {
            assert!(reader.rewrite(sources).is_err(), "{sources:?}");
        }
    }
}
