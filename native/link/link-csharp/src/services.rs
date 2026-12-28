//! The service that a class serves.

use js_regex::js_regex;
use link_api::Run;
use link_shared::services::bases_of;
use model::ClassInfo;

/// `Greeter` of a class with the supertype `Greeter.GreeterBase`.
// port: src/extractors/plugins/shared/grpc-stubs.ts#csharpGrpcService@b51a625d3936
pub(crate) fn grpc_service<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    bases_of(class, run).find_map(|base| {
        let found = js_regex!(r"(?:^|\.)(\w+)\.(\w+)Base$").exec(base, 0)?;
        found.get(1).filter(|service| found.get(2) == Some(*service))
    })
}
