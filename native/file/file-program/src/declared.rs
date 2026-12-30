//! Names that a file declares beside its functions and types.

use file_core::Record;
use model::Writer;

/// A name and the type that it stands for, as it is written.
#[derive(Debug, Clone, PartialEq)]
pub struct Named<'t> {
    pub name: &'t str,
    pub of: &'t str,
    /// From 1.
    pub line: u32,
}

impl Record for Named<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("type").text(self.of);
        out.key("line").whole(self.line.into());
    }
}

/// A variable that all functions of a file, or of a package, see.
#[derive(Debug, Clone, PartialEq)]
pub struct Variable<'t> {
    pub name: &'t str,
    /// Its place in the lines that were read, from 1.
    pub line: u32,
}

impl Record for Variable<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("name").text(self.name);
        out.key("line").whole(self.line.into());
    }
}
