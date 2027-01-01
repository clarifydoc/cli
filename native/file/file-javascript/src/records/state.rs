//! What a file keeps, watches and sends on: the flows of its properties, its stores, cells, subjects and buses.

use std::rc::Rc;

use model::Writer;

use super::column::record;
use super::{Column, Keyed, Text};

record! {
    pub struct BusEvent<'t> {
        kind: &'static str = "kind" always,
        bus: Text<'t> = "bus" always,
        args: Option<Vec<Text<'t>>> = "args",
        event: Option<Text<'t>> = "event",
        handler: Option<Text<'t>> = "handler",
        within: Option<Text<'t>> = "within",
        line: u32 = "line" always,
    }

    pub struct ContractCall<'t> {
        function_name: Text<'t> = "functionName" always,
        abi: Option<Text<'t>> = "abi",
        via: &'static str = "via" always,
        line: u32 = "line" always,
        argument_count: Option<u32> = "argCount",
    }

    /// What follows from the properties of a component (`PropFlows`).
    pub struct PropFlows<'t> {
        watchers: Vec<PropWatcher<'t>> = "watchers",
        bindings: Vec<PropWrite<'t>> = "bindings",
        argument_locals: Vec<ArgumentLocals<'t>> = "argLocals",
    }

    pub struct PropWatcher<'t> {
        prop: Text<'t> = "prop" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        registered_by: Option<RegisteredBy<'t>> = "registeredBy",
    }

    pub struct RegisteredBy<'t> {
        function: Text<'t> = "function" always,
        hook: Text<'t> = "hook" always,
    }

    pub struct PropWrite<'t> {
        component: Text<'t> = "component" always,
        prop: Text<'t> = "prop" always,
        line: u32 = "line" always,
        local: Text<'t> = "local" always,
        writes: Vec<Write<'t>> = "writes" always,
        state: Option<StateSource<'t>> = "state",
        function: Option<Text<'t>> = "function",
    }

    pub struct Write<'t> {
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        spelling: Text<'t> = "spelling" always,
    }

    pub struct StateSource<'t> {
        of: Option<Text<'t>> = "type",
        factory: Option<Text<'t>> = "factory",
    }

    pub struct ArgumentLocals<'t> {
        callee: Text<'t> = "callee" always,
        line: u32 = "line" always,
        function: Text<'t> = "function" always,
        args: Vec<Option<Text<'t>>> = "args" always,
        reference: bool = "reference",
    }

    /// Who writes the state of a store, and who watches it (`StoreWatch`).
    pub struct StoreWatch<'t> {
        watchers: Vec<StoreWatcher<'t>> = "watchers",
        writes: Vec<StoreWrite<'t>> = "writes",
        derived: Vec<StoreDerived<'t>> = "derived",
        state_writes: Vec<StateWrite<'t>> = "stateWrites",
        getter_reads: Vec<GetterReads<'t>> = "getterReads",
    }

    pub struct StoreWatcher<'t> {
        reads: Vec<StoreRead<'t>> = "reads" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        immediate: bool = "immediate",
        truthy_only: bool = "truthyOnly",
    }

    pub struct StoreRead<'t> {
        factory: Text<'t> = "factory" always,
        path: Text<'t> = "path" always,
    }

    pub struct StoreWrite<'t> {
        store: Text<'t> = "store" always,
        path: Text<'t> = "path" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        spelling: Text<'t> = "spelling" always,
        via_factory: bool = "viaFactory",
        falsy: bool = "falsy",
        instance: bool = "instance",
    }

    pub struct StoreDerived<'t> {
        store: Text<'t> = "store" always,
        member: Text<'t> = "member" always,
        reads: Vec<Text<'t>> = "reads" always,
    }

    pub struct StateWrite<'t> {
        path: Text<'t> = "path" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        spelling: Text<'t> = "spelling" always,
        falsy: bool = "falsy",
    }

    pub struct GetterReads<'t> {
        name: Text<'t> = "name" always,
        table: Text<'t> = "table" always,
        paths: Vec<Text<'t>> = "paths" always,
        getters: Vec<Text<'t>> = "getters",
        root_paths: Vec<Text<'t>> = "rootPaths",
        root_getters: Vec<Text<'t>> = "rootGetters",
    }

    /// The cells of a component, who gives them a value, and what runs then (`ReactiveCells`).
    pub struct ReactiveCells<'t> {
        writes: Vec<CellWrite<'t>> = "writes" always,
        triggers: Vec<CellTrigger<'t>> = "triggers" always,
        component: bool = "component",
    }

    pub struct CellWrite<'t> {
        cell: Text<'t> = "cell" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        spelling: Text<'t> = "spelling" always,
        falsy: bool = "falsy",
    }

    pub struct CellTrigger<'t> {
        cells: Vec<Text<'t>> = "cells" always,
        function: Text<'t> = "function" always,
        line: u32 = "line" always,
        truthy_only: bool = "truthyOnly",
        immediate: bool = "immediate",
    }

    /// Who sends on a subject, and who listens (`SubjectFlows`).
    pub struct SubjectFlows<'t> {
        /// The list stands there empty when a class only shows members that none has.
        subjects: Option<Vec<Subject<'t>>> = "subjects",
        nexts: Vec<SubjectNext<'t>> = "nexts",
        listens: Vec<SubjectListen<'t>> = "listens",
        types: Option<Keyed<'t, Keyed<'t, Text<'t>>>> = "types",
    }

    pub struct Subject<'t> {
        class: Text<'t> = "class" always,
        field: Text<'t> = "field" always,
        observes: Option<Text<'t>> = "observes",
        via: Option<Text<'t>> = "via",
    }

    pub struct SubjectNext<'t> {
        function: Text<'t> = "function" always,
        class: Text<'t> = "class" always,
        field: Text<'t> = "field" always,
        via: Option<Text<'t>> = "via",
        line: u32 = "line" always,
    }

    pub struct SubjectListen<'t> {
        function: Text<'t> = "function" always,
        class: Text<'t> = "class" always,
        field: Text<'t> = "field" always,
        via: Text<'t> = "via" always,
        line: u32 = "line" always,
        member: Option<Text<'t>> = "member",
    }

    pub struct StoreModule<'t> {
        name: Text<'t> = "name" always,
        reference: Text<'t> = "ref" always,
        line: u32 = "line" always,
    }

    /// What a file builds stores from (`StoreShapes`).
    pub struct StoreShapes<'t> {
        values: Keyed<'t, Shape<'t>> = "values",
        functions: Keyed<'t, ShapeFunction<'t>> = "functions",
        namespaced: Vec<Text<'t>> = "namespaced",
        spreads: Keyed<'t, Vec<Text<'t>>> = "spreads",
        root: bool = "root",
    }

    pub struct ShapeFunction<'t> {
        params: Vec<Option<Text<'t>>> = "params" always,
        locals: Keyed<'t, Option<Shape<'t>>> = "locals",
        returns: Vec<Option<Shape<'t>>> = "returns" always,
    }
}

/// An expression that a store is built from (`ShapeExpr`). Nothing stands for one that says nothing.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape<'t> {
    Name(Text<'t>),
    /// Every name that is taken out of an expression has the same one.
    Member(Option<Rc<Shape<'t>>>, Text<'t>),
    Call(Option<Box<Shape<'t>>>, Vec<Option<Shape<'t>>>),
    Object(Vec<ShapeEntry<'t>>),
    Function {
        line: u32,
        end: Option<u32>,
        returns: Option<Vec<Option<Shape<'t>>>>,
    },
    Either(Vec<Option<Shape<'t>>>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum ShapeEntry<'t> {
    Key(Text<'t>, Option<Shape<'t>>),
    Spread(Option<Shape<'t>>),
}

impl Column for Shape<'_> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| match self {
            Shape::Name(name) => name.write(out.key("ref")),
            Shape::Member(of, key) => {
                of.write(out.key("member"));
                key.write(out.key("key"));
            }
            Shape::Call(callee, args) => {
                callee.write(out.key("call"));
                args.write(out.key("args"));
            }
            Shape::Object(entries) => entries.write(out.key("object")),
            Shape::Function { line, end, returns } => {
                line.write(out.key("fn"));
                if end.is_there() {
                    end.write(out.key("end"));
                }
                if returns.is_there() {
                    returns.write(out.key("returns"));
                }
            }
            Shape::Either(shapes) => shapes.write(out.key("either")),
        });
    }
}

impl Column for ShapeEntry<'_> {
    fn write(&self, out: &mut Writer) {
        out.object(|out| match self {
            ShapeEntry::Key(key, value) => {
                key.write(out.key("key"));
                value.write(out.key("value"));
            }
            ShapeEntry::Spread(value) => value.write(out.key("spread")),
        });
    }
}
