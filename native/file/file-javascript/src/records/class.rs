//! The classes, interfaces, enumerations and object types of a file.

use super::column::record;
use super::{Function, Keyed, Text};

record! {
    /// A class, or what stands for one (`ClassInfo`).
    pub struct Class<'t> [ordered] {
        name: Text<'t> = "name" always,
        extends: Option<Text<'t>> = "extends" always,
        implements: Vec<Text<'t>> = "implements" always,
        decorators: Vec<Text<'t>> = "decorators" always,
        /// What says more of it than its name: `angular-component`, …
        markers: Vec<Text<'t>> = "markers",
        methods: Vec<Function<'t>> = "methods" always,
        properties: Vec<Property<'t>> = "properties" always,
        is_exported: bool = "isExported" always,
        registered: bool = "registered",
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
        table_name: Option<Text<'t>> = "tableName",
        /// Nothing for a class.
        kind: Option<&'static str> = "kind",
        type_parameter_names: Vec<Text<'t>> = "typeParameterNames",
        is_abstract: bool = "abstract",
        field_values: Keyed<'t, Text<'t>> = "fieldValues",
        /// What it hands to the constructor of its base.
        super_args: Vec<Text<'t>> = "superArgs",
        structural: bool = "structural",
        owner: Option<Text<'t>> = "owner",
        assigned_members: Vec<Text<'t>> = "assignedMembers",
        doc: Option<Text<'t>> = "doc",
    }

    /// A field of a class or a column of a table (`PropertyInfo`).
    pub struct Property<'t> {
        name: Text<'t> = "name" always,
        of: Option<Text<'t>> = "type" always,
        visibility: Option<&'static str> = "visibility" always,
        is_static: bool = "isStatic" always,
        sees_outer_type_parameters: Option<bool> = "seesOuterTypeParameters",
        is_readonly: bool = "isReadonly" always,
        decorators: Option<Vec<Text<'t>>> = "decorators",
        is_required: Option<bool> = "isRequired",
        qualifier: Option<Text<'t>> = "qualifier",
        column: Option<Text<'t>> = "column",
    }
}
