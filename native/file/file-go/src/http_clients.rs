//! The clients that a file gives an address: `src/extractors/plugins/go/http-clients.ts`. Not written yet: no file has one.

use file_program::ClientBase;

use crate::text::Text;

/// `extractGoHttpClientRegistrations`. The names of these clients (`goRegisteredClients`) are what `data_sources.rs` needs.
pub fn registrations<'t>(_text: &Text<'t>) -> Vec<ClientBase<'t>> {
    Vec::new()
}
