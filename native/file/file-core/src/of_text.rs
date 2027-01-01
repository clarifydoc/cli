//! What the text of a file says as a whole: its flags, and what it should not hold.

use model::{is_test_path, Value, Writer};

use crate::analysis::File;
use crate::flags::{self, Flags};
use crate::marks::Marks;
use crate::security::{merge, scan, Finding, Tainted};
use crate::source::Source;
use crate::spec::Spec;

pub struct OfText {
    flags: Flags,
    issues: Vec<Finding>,
}

impl OfText {
    /// `source` is the text of the file. `read` is what its language has made of it, where it has: that is what is searched.
    pub fn new(source: &Source, read: Option<&Source>, file: &File, spec: &Spec) -> Self {
        // What the text is searched for is what the language whose file it is says, as it says whether.
        let owner = file.owner.unwrap_or(spec);
        let search = (owner.search)();
        let marks = Marks::of(source.text().as_str(), &search.words);
        let flags = flags::of(source, &marks);
        let issues = |source: &Source, marks: &Marks, flags: &Flags| scan(source, marks, flags, search, file.path, is_test(file, owner));
        let issues = match read {
            _ if file.unsearched => Vec::new(),
            None => issues(source, &marks, &flags),
            Some(read) => {
                let marks = Marks::of(read.text().as_str(), &search.words);
                issues(read, &marks, &flags::of(read, &marks))
            }
        };
        OfText { flags, issues }
    }

    /// Whether a generator wrote the file.
    pub fn is_generated(&self) -> bool {
        self.flags.generated
    }

    /// Whether it was written to be small, and not to be read.
    pub fn is_minified(&self) -> bool {
        self.flags.minified
    }

    /// Whether it opens as the build of a library does.
    pub fn is_vendored(&self) -> bool {
        self.flags.vendored
    }

    /// Its lines, as an editor counts them.
    pub fn lines(&self) -> usize {
        self.flags.lines
    }

    /// Takes what is known of the values of a request into its findings. `lines` are those of its text.
    pub fn add_tainted(&mut self, tainted: Tainted, lines: &[&str]) {
        merge(&mut self.issues, tainted, lines);
    }

    /// Writes the flags that are up.
    // port: src/core/file-flags.ts#stampFlags@f9db33a858c9
    pub fn write_flags(&self, out: &mut Writer) {
        for (key, is) in [("minified", self.flags.minified), ("vendored", self.flags.vendored), ("generated", self.flags.generated)] {
            if is {
                out.key(key).boolean(true);
            }
        }
    }

    pub fn write_lines(&self, out: &mut Writer) {
        out.key("lineCount").whole(self.flags.lines as i64);
    }

    pub fn write_issues(&self, out: &mut Writer, path: &str) {
        out.some_list("securityIssues", &self.issues, |out, issue| {
            out.object(|out| {
                issue.category.write(out.key("category"), &());
                issue.severity.write(out.key("severity"), &());
                out.key("message").text(&issue.message);
                out.key("filePath").text(path);
                out.key("line").whole(issue.line as i64);
                out.key("snippet").text(&issue.snippet);
                if let Some(cwe) = issue.cwe {
                    out.key("cwe").text(cwe);
                }
                out.some_list("flow", &issue.flow, |out, (line, note)| {
                    out.object(|out| {
                        out.key("line").whole((*line).into());
                        out.key("note").text(note);
                    });
                });
            });
        });
    }
}

/// Whether the file is a test by the rules of a language.
pub fn is_test(file: &File, of: &Spec) -> bool {
    is_test_path(file.path, file.test_directories.iter().copied(), of.names_test, of.test_folder_counts)
}
