//! What the receiver of a call is, step by step (`chainPoint`, `linkedHeadDef`).

mod declared;
mod links;
pub(super) mod memo;
mod points;
mod results;
#[cfg(test)]
mod tests;
mod walk;
mod written;

pub(crate) use memo::Cache;

use link_api::{Run, Text};

/// A receiver with more steps than this is given no type.
const MAX_RECEIVER_CHAIN: usize = 64;
/// As many steps has the longest path that a member of an inline object type is stated by.
const MAX_STATED_PATH: usize = 4;

/// The class that a caller's name (`Garage.park`) starts with. Empty for a function outside of any, and for a route.
fn consumer_of(run: &Run, symbol: Text) -> Text {
    let name = run.texts.get(symbol);
    match name.split_once('.') {
        Some((class, _)) if !name.starts_with("route:") => run.texts.keep(class),
        _ => Text::EMPTY,
    }
}
