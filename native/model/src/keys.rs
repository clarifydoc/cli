//! The keys of the linker's three largest caches. Each is the parts TypeScript joins to one string, so a name that holds
//! the joining character cannot make two of them one.

use crate::files::FileId;
use crate::strings::Str;

/// What a module's name stands for in a file (`moduleMembers`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ModuleMembersKey {
    /// The file that asks, which is not always the one the scope lies in.
    pub caller: FileId,
    pub scope: FileId,
    pub module: Str,
    pub name: Str,
}

/// What a file hands on under a name (`forwarded`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ForwardedKey {
    pub file: FileId,
    pub name: Str,
}

/// What a name is inside a function (`scopedName`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct ScopedNameKey {
    pub file: FileId,
    pub source_file: FileId,
    pub source_symbol: Str,
    pub consumer: Str,
    pub name: Str,
    pub depth: u8,
    /// Whether the types of the name's branches are asked for too.
    pub branches: bool,
    /// Whether the name is the head of the receiver whose tail is being read.
    pub tail_head: bool,
    /// The line of the call, where a name resolves for each call.
    pub line: Option<u32>,
    /// The overload that holds the call: its line, and its column where that is known.
    pub holder: Option<(u32, Option<u32>)>,
}
