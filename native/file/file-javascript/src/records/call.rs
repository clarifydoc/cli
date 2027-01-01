//! A call of a function's body.

use model::Writer;

use super::column::record;
use super::{ArgumentOrigin, Column, Origin, Span, Text};

record! {
    /// A call (`CallInfo`). A reader that says only its name and its line is as good as one that knows more.
    pub struct Call<'t> [ordered] {
        name: Text<'t> = "name" always,
        kind: Kind = "kind" always,
        /// The file or the module that it reaches, or what it asks for.
        target: Option<Text<'t>> = "target" always,
        line: u32 = "line" always,
        column: Option<u32> = "column",
        /// The name is handed on, and not called here: `argument`, `attribute`, `return` or `property`.
        passed: Option<&'static str> = "passed",
        returned_as: Option<Text<'t>> = "returnedAs",
        library_option: Option<Text<'t>> = "libraryOption",
        map_member: bool = "mapMember",
        receiver_rebound: bool = "receiverRebound",
        /// A nearer binding holds the receiver's name, and nothing says of what type.
        receiver_untyped: bool = "receiverUntyped",
        receiver_from: Option<ReceiverFrom<'t>> = "receiverFrom",
        /// It is on the object of what the file exports.
        own_export: Option<ExportedName<'t>> = "ownExport",
        /// `call` or `apply`.
        through_verb: Option<&'static str> = "throughVerb",
        bound_locally: bool = "boundLocally",
        callback_param: bool = "callbackParam",
        declared_at: Option<Span> = "declaredAt",
        bound_outside: bool = "boundOutside",
        /// What it hands on, where that says something: an empty list is a hook that is handed nothing.
        args: Option<Vec<Text<'t>>> = "args",
        argument_count: Option<u32> = "argCount",
        argument_origins: Vec<ArgumentOrigin<'t>> = "argOrigins",
        /// Where the key comes from that chooses the object it is called on.
        index_origin: Option<Origin<'t>> = "indexOrigin",
        /// What it dispatches.
        key: Option<Text<'t>> = "key",
        receiver_type: Option<Text<'t>> = "receiverType",
        /// The token by which the receiver was looked up.
        receiver_qualifier: Option<Text<'t>> = "receiverQualifier",
        member: Option<Text<'t>> = "member",
        head_member: Option<Text<'t>> = "headMember",
        confidence: Option<&'static str> = "confidence",
        /// What the value comes from that it is called on.
        via: Option<Text<'t>> = "via",
        from_template: bool = "fromTemplate",
        alternative: bool = "alternative",
    }

    /// A name that the file exports, and the one it has in the file (`CallInfo.ownExport`).
    pub struct ExportedName<'t> {
        name: Text<'t> = "name" always,
        local: Option<Text<'t>> = "local",
    }

    /// Where the value of a receiver comes from (`CallInfo.receiverFrom`).
    pub struct ReceiverFrom<'t> {
        from: Text<'t> = "from" always,
        of: Option<Text<'t>> = "type",
        element: bool = "element",
        awaited: bool = "awaited",
        member: bool = "member",
    }
}

/// What a call reaches (`CallInfo.kind`).
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Something of the file, or nothing that is known.
    #[default]
    Internal,
    CrossFile,
    Request,
    Database,
}

impl Column for Kind {
    fn write(&self, out: &mut Writer) {
        out.text(match self {
            Kind::Internal => "internal",
            Kind::CrossFile => "cross-file",
            Kind::Request => "api-call",
            Kind::Database => "database",
        });
    }
}
