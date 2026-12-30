//! The servers that a test starts itself (`src/extractors/plugins/rust/own-servers.ts`): no route of the project answers there.

use file_program::{DataSource, Forms, PathCall};

/// Marks the requests that go to such a server.
pub fn mark_requests<'t>(_forms: &'t Forms<'t>, _sources: &mut [DataSource<'t>]) {}

/// Marks the arguments that are an address of such a server.
pub fn mark_arguments<'t>(_forms: &'t Forms<'t>, _calls: &mut [PathCall<'t>]) {}
