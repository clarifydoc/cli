//! Small projects of a contract and the code beside it, for the tests of this folder.

use crate::tables::Building;
use crate::tests::{list, object, with_hooks};
use crate::Cx;
use link_api::{Hooks, Text};
use model::RouteInfoKind;
use std::sync::LazyLock;

/// A language of contracts, one whose contracts are served by a class of the service alone, one that only asks, and code.
const FACTS: [&str; 2] = [
    r#"{"openapi":{"apiContract":true},"protobuf":{"apiContract":true,"handlerByServiceTie":true},"elm":{"clientOnly":true}}"#,
    r#"{"openapi":{},"protobuf":{},"elm":{},"java":{"hasLoaded":{"grpcServiceOf":true}}}"#,
];

/// A class serves the service that a base of the name `…Base` was made for.
static HOOKS: LazyLock<Hooks> =
    LazyLock::new(|| Hooks { grpc_service_of: Some(|class, run| class.extends.and_then(|base| run.text(base).strip_suffix("Base"))), ..Hooks::NONE });

/// A project of these files, each with its fields. The ending says the language: `.yaml` and `.proto` are contracts, `.elm`
/// only asks, `.java` is code. A file is of the sub-project of its first folder.
pub(super) fn with_project<T>(files: &[(&str, &[String])], test: impl FnOnce(Cx) -> T) -> T {
    let language = |path: &str| match path.rsplit_once('.').unwrap().1 {
        "yaml" => "openapi",
        "proto" => "protobuf",
        "elm" => "elm",
        _ => "java",
    };
    let file = |(path, holds): &(&str, &[String])| {
        let project = path.split('/').next().unwrap();
        let own = format!(r#""filePath":"{path}","language":"{}","projectId":"{project}""#, language(path));
        object(&[&own, &holds.join(",")])
    };
    let files = format!("[{}]", files.iter().map(file).collect::<Vec<_>>().join(","));
    with_hooks(&files, ["", "[]"], FACTS, &HOOKS, |run| test(Building::make(run, &mut ()).cx()))
}

/// A route of an API: `GET /clubs`.
pub(super) fn route(written: &str, line: u32, more: &str) -> String {
    let (method, path) = written.split_once(' ').unwrap();
    let method = if method == "-" { "null".to_owned() } else { format!(r#""{method}""#) };
    object(&[&format!(r#""httpMethod":{method},"path":"{path}","kind":"api","line":{line}"#), more])
}

pub(super) fn handler(name: &str) -> String {
    format!(r#""handler":"{name}""#)
}

/// The operation of a contract that a route states.
pub(super) fn operation(of: &str, method: &str) -> String {
    format!(r#""contract":{{"type":"{of}","method":"{method}"}}"#)
}

pub(super) fn routes(rows: &[String]) -> String {
    list("routes", rows)
}

/// A call of an endpoint.
pub(super) fn asks(target: &str, line: u32) -> String {
    list("dataSources", &[format!(r#"{{"name":"fetch","kind":"api-call","target":"{target}","line":{line}}}"#)])
}

/// The link of the first row of a file, in one line.
pub(super) fn link_of(cx: Cx, path: &str) -> String {
    let file = cx.file_of(path);
    let route = &cx.run.analysis(file).routes.of(cx.run.model())[0];
    let Some(link) = cx.contract_link(file, route).unwrap() else { return "none".to_owned() };
    let text = |text: Text| cx.run.texts.get(text);
    assert_eq!((link.source_file, link.source_line, route.kind), (file, route.line, RouteInfoKind::Api));
    assert_eq!(link.confidence, Some(model::Confidence::Inferred));
    let strategy = model::write(cx.run.model(), &link.strategy);
    let target = format!("{}#{}:{}", cx.run.path(link.target_file), text(link.target_symbol), link.target_line);
    format!("{} > {target} {}", text(link.call_name), strategy.trim_matches('"'))
}
