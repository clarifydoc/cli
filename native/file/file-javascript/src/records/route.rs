//! The routes that a file declares, and what it says of them that only the whole project makes a route of.

use model::Writer;

use super::column::record;
use super::{Call, Column, Json, Text};

record! {
    /// A route of a server or of a client (`RouteInfo`).
    pub struct Route<'t> [ordered] {
        path: Text<'t> = "path" always,
        http_method: Option<Text<'t>> = "httpMethod" always,
        /// `api` or `frontend`.
        kind: &'static str = "kind" always,
        handler: Option<Text<'t>> = "handler" always,
        /// What it shows. A route that shows nothing says so.
        component_path: Option<Option<Text<'t>>> = "componentPath",
        props_from_route: Option<PropsFromRoute<'t>> = "propsFromRoute",
        redirect_to: Option<Text<'t>> = "redirectTo",
        name: Option<Text<'t>> = "name",
        calls: Vec<Call<'t>> = "calls" always,
        middleware: Vec<Text<'t>> = "middleware" always,
        line: u32 = "line" always,
        handler_end_line: Option<u32> = "handlerEndLine",
        responses: Vec<Response<'t>> = "responses",
        mount: bool = "mount",
        internal: bool = "internal",
        declared_in: Option<Text<'t>> = "declaredIn",
        owner: Option<Text<'t>> = "owner",
        middleware_calls: Vec<Text<'t>> = "middlewareCalls",
        auth: Option<Auth<'t>> = "auth",
        versions: Vec<Text<'t>> = "versions",
        params: Vec<RequestParam<'t>> = "params",
        filters: Vec<Filter<'t>> = "filters",
        path_template: Option<Text<'t>> = "pathTemplate",
        contract: Option<Contract<'t>> = "contract",
        prefix_unresolved: Option<Text<'t>> = "prefixUnresolved",
        leads_to: Vec<LeadsTo<'t>> = "leadsTo",
        mount_module: Option<Text<'t>> = "mountModule",
    }

    /// What a handler answers with.
    pub struct Response<'t> {
        status: Option<u32> = "status" always,
        keys: Option<Vec<Text<'t>>> = "keys",
        of: Option<Text<'t>> = "type",
    }

    /// What a handler reads of its request (`RouteParamInfo`).
    pub struct RequestParam<'t> {
        name: Text<'t> = "name" always,
        of: Option<Text<'t>> = "type" always,
        binding: Option<&'static str> = "binding" always,
        inferred: bool = "inferred",
    }

    pub struct Auth<'t> {
        policies: Vec<Text<'t>> = "policies" always,
        roles: Vec<Text<'t>> = "roles" always,
        schemes: Vec<Text<'t>> = "schemes" always,
        anonymous: bool = "anonymous" always,
        inherited: bool = "inherited" always,
    }

    pub struct Filter<'t> {
        text: Text<'t> = "text" always,
        kind: &'static str = "kind" always,
        inherited: bool = "inherited",
        /// `false` for one that switches off what it names: `SkipThrottle`.
        enabled: Option<bool> = "enabled",
    }

    /// The method of an interface that the route answers for.
    pub struct Contract<'t> {
        of: Text<'t> = "type" always,
        method: Text<'t> = "method" always,
    }

    /// A route that this one goes on to.
    pub struct LeadsTo<'t> {
        path: Text<'t> = "path" always,
        on: Option<Text<'t>> = "on",
        redirect: bool = "redirect",
    }

    /// A property of a page and the part of the address that fills it.
    pub struct PropFromRoute<'t> {
        prop: Text<'t> = "prop" always,
        kind: &'static str = "kind" always,
        name: Text<'t> = "name" always,
    }

    /// What a file says of routes that the project makes one of (`RouteFact`). What is in `data` is the matter of the one who
    /// reads it.
    pub struct RouteFact<'t> {
        kind: &'static str = "kind" always,
        line: u32 = "line" always,
        owner: Option<Text<'t>> = "owner",
        data: Json = "data",
    }
}

/// Which parts of its address a page takes as its properties.
#[derive(Debug, Clone, PartialEq)]
pub enum PropsFromRoute<'t> {
    All,
    These(Vec<PropFromRoute<'t>>),
}

impl Column for PropsFromRoute<'_> {
    fn write(&self, out: &mut Writer) {
        match self {
            PropsFromRoute::All => out.boolean(true),
            PropsFromRoute::These(props) => props.write(out),
        }
    }
}
