//! Where a value comes from.

use super::column::record;
use super::Text;

record! {
    /// Where an argument of a call comes from (`CallInfo.argOrigins`).
    pub struct ArgumentOrigin<'t> {
        index: u32 = "index" always,
        origin: Origin<'t> = "origin" always,
        /// How the value was made of what it comes from.
        derivation: Vec<Step<'t>> = "derivation",
        /// The field of the object that is handed on.
        field: Option<Text<'t>> = "field",
        transform: Option<Text<'t>> = "transform",
    }

    /// Where a value comes from (`CallArgOrigin.origin`).
    pub struct Origin<'t> {
        kind: &'static str = "kind" always,
        name: Option<Text<'t>> = "name",
        /// The text of a literal.
        value: Option<Text<'t>> = "value",
        /// The name of a constant.
        constant: Option<Text<'t>> = "ref",
        /// The library calls that run the function whose parameter it is.
        via: Option<Vec<Text<'t>>> = "via",
        index: Option<u32> = "index",
        field: Option<Text<'t>> = "field",
        member: Option<Text<'t>> = "member",
    }

    /// One step on the way from what a value comes from (`ValueStep`).
    pub struct Step<'t> {
        kind: &'static str = "kind" always,
        name: Option<Text<'t>> = "name",
        object: Option<Text<'t>> = "object",
        line: u32 = "line" always,
        index: Option<u32> = "index",
        key: Option<Text<'t>> = "key",
        from: Option<Text<'t>> = "from",
        from_line: Option<u32> = "fromLine",
        field: Option<Text<'t>> = "field",
        query: bool = "query",
    }
}
