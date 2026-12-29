//! What opens a dialog or a form without a route or an import that says so. Each language that has such a way of its own has
//! a rule for it.

use link_api::{Run, Text};
use model::FileId;

/// A file that opens another one (`ComponentLaunch`), and the function that does it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Launch {
    pub source_file: FileId,
    pub source_symbol: Text,
    pub target_file: FileId,
    pub launcher: Text,
    pub line: u32,
}

/// What a rule reads of a link.
#[derive(Clone, Copy)]
pub struct Called {
    pub source_file: FileId,
    pub source_symbol: Text,
    pub source_line: u32,
    pub call_name: Text,
    pub target_file: FileId,
    pub target_symbol: Text,
    /// It leads back to the user that bound what it reaches (`viaUsage`), who does not open it for that.
    pub is_from_usage: bool,
}

/// What a rule is asked with: the links are those that hold behind the linker.
pub struct LaunchCx<'r, 'm> {
    pub run: &'r Run<'m>,
    pub links: &'r [Called],
}

pub type LaunchRule = fn(&LaunchCx) -> Vec<Launch>;
