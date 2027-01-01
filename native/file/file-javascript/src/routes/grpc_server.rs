//! The services of a gRPC server: `server.addService(league.MatchService.service, { getMatch: show, listMatches })`.
//!
//! Each member answers for the method of its name. The name begins with a capital there, as the `.proto` has it. The address is
//! known by the `.proto` alone, so the path names the service and the method.

use crate::contract_handlers::contract_handler_objects;
use crate::index::Index;
use crate::records::{Contract, Route};

/// The reading of a file without a tree (`ADD_SERVICE_RE`, `objectBody`) has no part here: there is always one.
///
// port: src/extractors/plugins/javascript/routes/grpc-server.ts#extractGrpcJsServices@6dc7cb0d145c
pub fn extract_grpc_js_services<'t>(index: &Index<'t>) -> Vec<Route<'t>> {
    if !index.text.contains(".addService") {
        return Vec::new();
    }
    let mut routes = Vec::new();
    for object in contract_handler_objects(index).into_iter().filter(|object| object.kind == "grpc") {
        for member in object.members {
            let method = with_capital(&member.name);
            routes.push(Route {
                path: format!("{}#{method}", object.service).into(),
                kind: "api",
                handler: Some(member.handler),
                contract: Some(Contract { of: object.service.clone(), method: method.into() }),
                prefix_unresolved: Some(["contract:", &object.service].concat().into()),
                line: object.line,
                order: vec![("contract", "handler"), ("prefixUnresolved", "handler")],
                ..Route::default()
            });
        }
    }
    routes
}

/// `getMatch` as `GetMatch`. A letter that takes two places in JavaScript stays as it is.
fn with_capital(name: &str) -> String {
    let (first, rest) = name.split_at(name.chars().next().filter(|first| first.len_utf16() == 1).map_or(0, char::len_utf8));
    [&first.to_uppercase(), rest].concat()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_method_begins_with_a_capital() {
        assert_eq!(
            ["getMatch", "GetMatch", "élan", "_kick", "\u{10428}ta", ""].map(with_capital),
            ["GetMatch", "GetMatch", "Élan", "_kick", "\u{10428}ta", ""]
        );
    }
}
