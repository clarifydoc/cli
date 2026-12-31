//! A route that a file serves, and what else it tells of routes, and how they stand in the analysis.

use std::borrow::Cow;

use file_core::facts::keys::{names, text, text_list, whole};
use file_core::facts::CallList;
use file_core::{write_record, Auth, Record, RouteParam};
use model::Writer;

/// A route (`RouteInfo`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Route<'t> {
    pub path: Cow<'t, str>,
    /// None: it answers whatever the method is.
    pub method: Option<Cow<'t, str>>,
    pub handler: Option<Cow<'t, str>>,
    /// Those of a handler that is written where the route is.
    pub calls: CallList<'t>,
    /// The guards and the other steps before the handler, as they are written.
    pub middleware: Vec<Cow<'t, str>>,
    /// The functions among them.
    pub middleware_calls: Vec<Cow<'t, str>>,
    pub middleware_calls_place: Place,
    /// From 1.
    pub line: u32,
    pub owner: Option<Cow<'t, str>>,
    /// The function that declares it, where a part of the path is what that one is given.
    pub registrar: Option<Cow<'t, str>>,
    pub holes: Vec<Hole<'t>>,
    /// The types that its handler works on.
    pub handler_types: Vec<Cow<'t, str>>,
    /// Those of its handler, where the file says them.
    pub params: Vec<RouteParam<'t>>,
    pub auth: Option<Auth<'t>>,
    /// Why its path is no whole one.
    pub prefix_unresolved: Option<Cow<'t, str>>,
}

/// The place of the called middleware in the record: the TypeScript has it from the start, or learns it later.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Place {
    #[default]
    BeforeTheLine,
    BeforeAuth,
    BehindAuth,
}

/// A part of a path that is what a parameter holds (`RouteInfo.registrarHoles`).
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Hole<'t> {
    pub hole: Cow<'t, str>,
    pub param: Option<u32>,
    pub method: Option<Cow<'t, str>>,
}

impl Record for Route<'_> {
    fn write(&self, out: &mut Writer) {
        let called = |out: &mut Writer, place| {
            if self.middleware_calls_place == place {
                names(out, "middlewareCalls", &self.middleware_calls);
            }
        };
        out.key("path").text(&self.path);
        out.key("httpMethod").text_or_null(self.method.as_deref());
        out.key("kind").text("api");
        out.key("handler").text_or_null(self.handler.as_deref());
        out.key("calls").list(&self.calls.list, write_record);
        text_list(out.key("middleware"), &self.middleware);
        called(out, Place::BeforeTheLine);
        out.key("line").whole(self.line.into());
        text(out, "owner", self.owner.as_deref());
        text(out, "registrar", self.registrar.as_deref());
        out.some_list("registrarHoles", &self.holes, |out, hole| {
            out.object(|out| {
                out.key("hole").text(&hole.hole);
                whole(out, "param", hole.param);
                text(out, "method", hole.method.as_deref());
            });
        });
        names(out, "handlerTypes", &self.handler_types);
        out.some_list("params", &self.params, write_record);
        called(out, Place::BeforeAuth);
        if let Some(auth) = &self.auth {
            auth.write(out);
        }
        called(out, Place::BehindAuth);
        text(out, "prefixUnresolved", self.prefix_unresolved.as_deref());
    }
}

/// What a file tells of routes that only the whole project can make routes of (`RouteFact`).
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct RouteFact<'t> {
    pub kind: &'static str,
    /// From 1. 0 where it is told of the file.
    pub line: u32,
    pub owner: Option<Cow<'t, str>>,
    /// In JSON: every kind has its own.
    pub data: String,
}

impl RouteFact<'_> {
    /// One that no function owns, with the object that `write` gives the keys of.
    pub fn new(kind: &'static str, line: u32, write: impl FnOnce(&mut Writer)) -> Self {
        RouteFact { kind, line, owner: None, data: Writer::text_of(|out| out.object(write)) }
    }
}

impl Record for RouteFact<'_> {
    fn write(&self, out: &mut Writer) {
        out.key("kind").text(self.kind);
        out.key("line").whole(self.line.into());
        text(out, "owner", self.owner.as_deref());
        out.key("data").json(&self.data);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use file_core::pieces::json;

    #[test]
    fn a_route_says_what_it_has() {
        let route = Route {
            path: "/clubs/{club}".into(),
            method: Some("GET".into()),
            handler: Some("clubs.Show".into()),
            middleware: vec!["Referee()".into()],
            middleware_calls: vec!["Referee".into()],
            line: 4,
            owner: Some("fn:Serve".into()),
            registrar: Some("Serve".into()),
            holes: vec![Hole { hole: "{club}".into(), param: Some(1), method: Some("Name".into()) }],
            handler_types: vec!["Club".into()],
            params: vec![RouteParam { name: "club", binding: Some("route"), inferred: true, ..RouteParam::default() }],
            auth: Some(Auth { roles: vec!["COACH".into()], ..Auth::default() }),
            prefix_unresolved: Some("base:league".into()),
            ..Route::default()
        };
        assert_eq!(
            json(&route),
            r#"{"path":"/clubs/{club}","httpMethod":"GET","kind":"api","handler":"clubs.Show","calls":[],"middleware":["Referee()"],"middlewareCalls":["Referee"],"line":4,"owner":"fn:Serve","registrar":"Serve","registrarHoles":[{"hole":"{club}","param":1,"method":"Name"}],"handlerTypes":["Club"],"params":[{"name":"club","type":null,"binding":"route","inferred":true}],"auth":{"policies":[],"roles":["COACH"],"schemes":[],"anonymous":false,"inherited":false},"prefixUnresolved":"base:league"}"#
        );
    }

    #[test]
    fn middleware_that_is_told_later_stands_later() {
        let of = |place| {
            let auth = Some(Auth::default());
            let json = json(&Route { middleware_calls: vec!["Referee".into()], middleware_calls_place: place, auth, ..Route::default() });
            [json.find("middlewareCalls"), json.find("line"), json.find("auth")].map(Option::unwrap)
        };
        let [called, line, auth] = of(Place::BeforeTheLine);
        assert!(called < line && line < auth);
        let [called, line, auth] = of(Place::BeforeAuth);
        assert!(line < called && called < auth);
        let [called, _, auth] = of(Place::BehindAuth);
        assert!(auth < called);
    }

    #[test]
    fn a_fact_holds_what_its_kind_says() {
        let fact = RouteFact { kind: "kickoff", line: 0, owner: Some("Serve".into()), data: "null".into() };
        assert_eq!(json(&fact), r#"{"kind":"kickoff","line":0,"owner":"Serve","data":null}"#);
    }
}
