//! What a file loads and lets others see, and its functions.

use super::column::record;
use super::{Calls, Flow, Keyed, Origin, RequestParam, Response, Text, SETUP};

record! {
    /// Where something stands: its lines from 1, its columns from 0 (`DeclarationSpan`).
    #[derive(Copy, Eq, Hash)]
    pub struct Span {
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
        column: u32 = "column" always,
        end_column: u32 = "endColumn" always,
    }

    /// The first and the last line of something.
    #[derive(Copy, Eq, Hash)]
    pub struct Lines {
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
    }

    /// What a file loads (`ImportInfo`).
    pub struct Import<'t> {
        source: Text<'t> = "source" always,
        specifiers: Vec<Text<'t>> = "specifiers" always,
        is_default: bool = "isDefault" always,
        is_namespace: bool = "isNamespace" always,
        is_type: bool = "isType" always,
        line: u32 = "line" always,
        common_js: bool = "commonJs",
        dynamic: bool = "dynamic",
        /// The function that it stands in.
        scope: Option<Lines> = "scope",
        /// The names that the file has for some of them, each with the one that the module has.
        aliases: Keyed<'t, Text<'t>> = "aliases",
        /// Nothing of it is read before all modules are loaded.
        late_reads: bool = "lateReads",
        unused: Vec<Text<'t>> = "unused",
        /// The file runs the other one, and takes nothing of it over.
        executes: bool = "executes",
        /// The project calls it by this name; the file has another one.
        rewritten: bool = "rewritten",
        in_scope: Option<InScope<'t>> = "inScope",
    }

    /// The names of a module that stand in the file as if they were its own.
    pub struct InScope<'t> {
        module: Text<'t> = "module" always,
        names: Option<Vec<Text<'t>>> = "names",
        except: Option<Vec<Text<'t>>> = "except",
        shared: bool = "shared",
        transitive: bool = "transitive",
    }

    /// What a file lets others see (`ExportInfo`).
    pub struct Export<'t> {
        name: Text<'t> = "name" always,
        kind: &'static str = "kind" always,
        line: u32 = "line" always,
        /// The module that it comes from, as it is written.
        source: Option<Text<'t>> = "source",
        source_name: Option<Text<'t>> = "sourceName",
        instance_of: Option<Text<'t>> = "instanceOf",
        factory_of: Option<Text<'t>> = "factoryOf",
        returns_entry_of: Option<EntryOf<'t>> = "returnsEntryOf",
    }

    /// The table that a function gives an entry of, and the parameter that says which.
    pub struct EntryOf<'t> {
        table: Text<'t> = "table" always,
        param: Text<'t> = "param" always,
    }

    /// A function or a method (`FunctionInfo`).
    pub struct Function<'t> [ordered] {
        name: Text<'t> = "name" always,
        params: Vec<Param<'t>> = "params" always,
        return_type: Option<Text<'t>> = "returnType" always,
        is_async: bool = "isAsync" always,
        is_exported: bool = "isExported" always,
        decorators: Vec<Text<'t>> = "decorators" always,
        calls: Calls<'t> = "calls" always,
        line: u32 = "line" always,
        end_line: u32 = "endLine" always,
        column: Option<u32> = "column",
        end_column: Option<u32> = "endColumn",
        is_abstract: bool = "abstract",
        iife_local: bool = "iifeLocal",
        /// The function that it is declared in.
        local_to: Option<Span> = "localTo",
        /// A signature has them first: see `order`.
        type_parameter_names: Vec<Text<'t>> = "typeParameterNames",
        is_static: bool = "isStatic",
        sees_outer_type_parameters: Option<bool> = "seesOuterTypeParameters",
        /// `get` or `set`.
        accessor: Option<&'static str> = "accessor",
        local_types: Vec<Local<'t>> = "localTypes",
        value_flow: Vec<Flow<'t>> = "valueFlow",
        field_writes: Vec<FieldWrite<'t>> = "fieldWrites",
        throws: Vec<Throw<'t>> = "throws",
        field_reads: Vec<FieldRead<'t>> = "fieldReads",
        returned_spreads: Vec<Text<'t>> = "returnedSpreads",
        /// What the object that it returns has. An empty one is said too.
        returned_members: Option<Vec<Returned<'t>>> = "returnedMembers",
        returned_listed: Option<Vec<Returned<'t>>> = "returnedListed",
        derived_locals: Vec<DerivedLocal<'t>> = "derivedLocals",
        /// `computed` or `watch`.
        reactive_getter: Option<&'static str> = "reactiveGetter",
        returned_from: Vec<Text<'t>> = "returnedFrom",
        returns_entry_of: Option<EntryOf<'t>> = "returnsEntryOf",
        url_template: Option<Text<'t>> = "urlTemplate",
        url_template_alternatives: Vec<Text<'t>> = "urlTemplateAlternatives",
        url_template_base: Option<Text<'t>> = "urlTemplateBase",
        request_descriptor: Option<RequestDescriptor<'t>> = "requestDescriptor",
        request_access: Vec<RequestParam<'t>> = "requestAccess",
        responses: Vec<Response<'t>> = "responses",
        block_scope: Option<Lines> = "blockScope",
        test_case: Option<TestCase<'t>> = "testCase",
        only_called: bool = "onlyCalled",
        /// The sentence that the comment above it says.
        doc: Option<Text<'t>> = "doc",
    }

    /// A parameter (`ParamInfo`).
    pub struct Param<'t> {
        name: Text<'t> = "name" always,
        of: Option<Text<'t>> = "type" always,
        default_value: Option<Text<'t>> = "defaultValue" always,
        default_callback: Option<Text<'t>> = "defaultCallback",
        qualifier: Option<Text<'t>> = "qualifier",
        variadic: bool = "variadic",
        optional: bool = "optional",
    }

    /// A name of a function's body and what is known of its type (`FunctionInfo.localTypes`).
    pub struct Local<'t> {
        name: Text<'t> = "name" always,
        /// Empty where only `from` or `alias_of` says it.
        of: Text<'t> = "type" always,
        /// The call whose result it holds.
        from: Option<Text<'t>> = "from",
        /// Where the key comes from of the record that `from` reads.
        index_origin: Option<Origin<'t>> = "indexOrigin",
        member: bool = "member",
        destructured: bool = "destructured",
        from_index: Option<u32> = "fromIndex",
        element: bool = "element",
        awaited: bool = "awaited",
        /// What the names of one condition have in common: the unit of UTF-16 that it begins at.
        choice: Option<u32> = "choice",
        key: Option<Text<'t>> = "key",
        alias_of: Option<Text<'t>> = "aliasOf",
        qualifier: Option<Text<'t>> = "qualifier",
    }

    /// A field that a function gives a value.
    pub struct FieldWrite<'t> {
        member: Text<'t> = "member" always,
        receiver: Text<'t> = "receiver" always,
        line: u32 = "line" always,
        class: Option<Text<'t>> = "class",
    }

    /// A field that a function reads.
    pub struct FieldRead<'t> {
        member: Text<'t> = "member" always,
        receiver: Text<'t> = "receiver" always,
        line: u32 = "line" always,
    }

    pub struct Throw<'t> {
        of: Text<'t> = "type" always,
        line: u32 = "line" always,
        declared: bool = "declared",
    }

    /// A member of an object that a function returns (`FunctionInfo.returnedMembers`).
    pub struct Returned<'t> {
        key: Text<'t> = "key" always,
        local: Option<Text<'t>> = "local",
        kind: &'static str = "kind" always,
        from: Option<Text<'t>> = "from",
    }

    /// What a function is of a test.
    pub struct TestCase<'t> {
        title: Text<'t> = "title" always,
        path: Vec<Text<'t>> = "path" always,
        kind: &'static str = "kind" always,
    }

    /// A name that holds what follows from a parameter.
    pub struct DerivedLocal<'t> {
        local: Text<'t> = "local" always,
        param: u32 = "param" always,
        derivation: Vec<super::Step<'t>> = "derivation",
    }

    /// The object that a function makes for a request: the key of its address, and the addresses.
    pub struct RequestDescriptor<'t> {
        key: Text<'t> = "key" always,
        url_templates: Vec<Text<'t>> = "urlTemplates" always,
    }
}

impl<'t> Function<'t> {
    /// The function that stands for what a file runs outside of its functions.
    pub fn setup(calls: Calls<'t>) -> Self {
        Function { name: SETUP.into(), calls, line: 1, end_line: 1, ..Function::default() }
    }
}
