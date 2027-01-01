//! What a file asks of others: requests, databases, stores, queues.

use super::column::record;
use super::{Call, Keyed, Origin, Text};

record! {
    /// What a file reads or writes outside of itself (`DataSourceInfo`).
    pub struct DataSource<'t> [ordered] {
        kind: &'static str = "kind" always,
        name: Text<'t> = "name" always,
        target: Option<Text<'t>> = "target" always,
        /// The channel that an event is sent in, `*` at its end for any rest.
        topic: Option<Text<'t>> = "topic",
        target_alternatives: Vec<Text<'t>> = "targetAlternatives",
        env_ref: Option<Text<'t>> = "envRef",
        target_choice: bool = "targetChoice",
        receiver_is_instance: bool = "receiverIsInstance",
        line: u32 = "line" always,
        column: Option<u32> = "column",
        /// `read` or `write`.
        access: Option<&'static str> = "access",
        where_fields: Vec<WhereField<'t>> = "whereFields",
        endpoint: Option<Text<'t>> = "endpoint",
        path_values: Option<PathValue<'t>> = "pathValues",
        client: Option<Text<'t>> = "client",
        client_unconfirmed: bool = "clientUnconfirmed",
        request_body: Option<Schema<'t>> = "requestBody",
        response_reads: Vec<Text<'t>> = "responseReads",
        expected_response_fields: Vec<Text<'t>> = "expectedResponseFields",
        calls: Vec<Call<'t>> = "calls" always,
        target_confidence: Option<&'static str> = "targetConfidence",
        entity: Option<Text<'t>> = "entity",
        joined: bool = "joined",
        target_ref: Option<Text<'t>> = "targetRef",
        topic_syntax: Option<&'static str> = "topicSyntax",
        base_env: Option<Text<'t>> = "baseEnv",
        handler: Option<Text<'t>> = "handler",
        channel_parameter: Option<Text<'t>> = "channelParameter",
        method_param: Option<u32> = "methodParam",
        this_unbound: bool = "thisUnbound",
    }

    /// A field that a query compares, and with what.
    pub struct WhereField<'t> {
        field: Text<'t> = "field" always,
        origin: Origin<'t> = "origin" always,
        transform: Option<Text<'t>> = "transform",
    }

    /// The hole of an address and the field that fills it.
    pub struct PathValue<'t> {
        index: u32 = "index" always,
        field: Text<'t> = "field" always,
    }

    /// The shape of what a request sends (`JsonSchemaNode`).
    pub struct Schema<'t> [ordered] {
        of: Option<&'static str> = "type",
        format: Option<Text<'t>> = "format",
        nullable: bool = "nullable",
        properties: Option<Keyed<'t, Schema<'t>>> = "properties",
        additional_properties: Option<Further<'t>> = "additionalProperties",
        required: Option<Vec<Text<'t>>> = "required",
        items: Option<Box<Schema<'t>>> = "items",
        reference: Option<Text<'t>> = "$ref",
        choices: Option<Vec<Text<'t>>> = "enum",
    }

    /// What changes something that is held (`DataMutationInfo`).
    pub struct Mutation<'t> {
        kind: &'static str = "kind" always,
        target: Text<'t> = "target" always,
        value: Option<Text<'t>> = "value" always,
        line: u32 = "line" always,
    }

    /// A relation between two entities (`EntityRelation`). A foreign key can be asked for and not found: that is said.
    pub struct EntityRelation<'t> [ordered] {
        from_entity: Text<'t> = "fromEntity" always,
        from_line: Option<u32> = "fromLine",
        from_field: Text<'t> = "fromField" always,
        to_entity: Text<'t> = "toEntity" always,
        cardinality: &'static str = "cardinality" always,
        foreign_key: Option<Option<Text<'t>>> = "foreignKey",
        inverse_field: Option<Option<Text<'t>>> = "inverseField",
        join_table: Option<Option<Text<'t>>> = "joinTable",
        optional: Option<bool> = "optional",
        orm: Option<Text<'t>> = "orm",
        confidence: Option<&'static str> = "confidence",
    }

    /// A step of a migration (`SchemaOp`).
    pub struct SchemaOp<'t> {
        op: &'static str = "op" always,
        table: Text<'t> = "table" always,
        column: Option<Text<'t>> = "column",
        to: Option<Text<'t>> = "to",
        of: Option<Option<Text<'t>>> = "type",
        line: u32 = "line" always,
    }
}

/// What the other keys of an object hold.
#[derive(Debug, Clone, PartialEq)]
pub enum Further<'t> {
    Allowed(bool),
    Of(Box<Schema<'t>>),
}

impl super::Column for Further<'_> {
    fn write(&self, out: &mut model::Writer) {
        match self {
            Further::Allowed(is) => out.boolean(*is),
            Further::Of(schema) => schema.write(out),
        }
    }
}
