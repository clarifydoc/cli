//! The input for one file: named fields and, behind them, the text of the file.
//!
//! A field is a line with its name and the length of its value in bytes, and the value behind it: no sign inside a value
//! means anything. An empty line ends the fields, and what follows it is the text. A field that can have several values is
//! given once for each. The crate's comment names the fields.

use file_core::OtherFile;

use crate::Done;

#[derive(Default)]
pub struct Input<'a> {
    pub path: &'a str,
    pub project: &'a str,
    pub owner: Option<&'a str>,
    pub test_directories: Vec<&'a str>,
    pub other_files: Vec<OtherFile<'a>>,
    pub renamed: Vec<(&'a str, &'a str)>,
    pub required: Vec<(&'a str, &'a str)>,
    pub components: Vec<(&'a str, &'a str)>,
    pub scoped_path: Option<&'a str>,
    pub frameworks: Vec<&'a str>,
    pub text: &'a str,
}

impl<'a> Input<'a> {
    pub fn of(input: &'a str) -> Done<Self> {
        let mut given = Input::default();
        let mut rest = input;
        // The list that the last name of a module went into.
        let mut last = None;
        loop {
            let (head, behind) = rest.split_once('\n').ok_or("the fields have no end")?;
            if head.is_empty() {
                given.text = behind;
                return Ok(given);
            }
            let wrong = || format!("the field `{head}` cannot be read");
            let (name, length) = head.split_once(' ').ok_or_else(wrong)?;
            let (value, behind) = length.parse().ok().and_then(|length| behind.split_at_checked(length)).ok_or_else(wrong)?;
            match name {
                "path" => given.path = value,
                "project" => given.project = value,
                "owner" => given.owner = Some(value),
                "tests" => given.test_directories.push(value),
                "other" => given.other_files.push(OtherFile { path: value, text: None }),
                "module" | "required" | "component" => {
                    given.names(name).push((value, value));
                    last = Some(name);
                }
                "named" => {
                    if let Some((_, named)) = given.names(last.ok_or_else(wrong)?).last_mut() {
                        *named = value;
                    }
                }
                "scoped" => given.scoped_path = Some(value),
                "framework" => given.frameworks.push(value),
                "holds" => given.other_files.last_mut().ok_or_else(wrong)?.text = Some(value),
                _ => return Err(wrong()),
            }
            rest = behind;
        }
    }

    /// The names that a field goes into.
    fn names(&mut self, field: &str) -> &mut Vec<(&'a str, &'a str)> {
        match field {
            "required" => &mut self.required,
            "component" => &mut self.components,
            _ => &mut self.renamed,
        }
    }
}

/// The paths of the files a reading asks for, each as the field that is to come back with the input.
pub fn asked(paths: &[String]) -> String {
    paths.iter().map(|path| field("other", path)).collect()
}

fn field(name: &str, value: &str) -> String {
    format!("{name} {}\n{value}", value.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_value_takes_any_sign() {
        let head = [
            ("path", "\u{e9}\nb.scss"),
            ("tests", ""),
            ("project", "a\0b"),
            ("owner", "kit"),
            ("tests", "path 1\n"),
            ("other", "c"),
            ("other", "d"),
            ("holds", "\n\n"),
            ("module", "@kit"),
            ("named", "src/kit"),
            ("component", "@/Club.vue"),
            ("required", "@ball"),
            ("named", "src/ball"),
            ("module", "@boot"),
            ("scoped", "pages/club.ts"),
            ("framework", "nextjs"),
            ("framework", "react"),
        ];
        let input = head.map(|(name, value)| field(name, value)).concat() + "\npath 3\n@use";
        let given = Input::of(&input).unwrap();
        assert_eq!((given.path, given.project, given.owner, given.text), ("\u{e9}\nb.scss", "a\0b", Some("kit"), "path 3\n@use"));
        assert_eq!(given.test_directories, ["", "path 1\n"]);
        assert_eq!(given.other_files, [OtherFile { path: "c", text: None }, OtherFile { path: "d", text: Some("\n\n") }]);
        assert_eq!(given.renamed, [("@kit", "src/kit"), ("@boot", "@boot")]);
        assert_eq!((given.required, given.components), (vec![("@ball", "src/ball")], vec![("@/Club.vue", "@/Club.vue")]));
        assert_eq!((given.scoped_path, given.frameworks), (Some("pages/club.ts"), vec!["nextjs", "react"]));
        assert_eq!(Input::of("\n").unwrap().text, "");
    }

    #[test]
    fn what_is_no_field_is_an_error() {
        for wrong in ["", "path 1\na", "path\n\n", "path x\na\n", "path 9\na\n", "path 1\n\u{e9}\n", "Path 1\na\n", "holds 1\na\n", "named 1\na\n"] {
            assert!(Input::of(wrong).is_err(), "{wrong:?}");
        }
    }
}
