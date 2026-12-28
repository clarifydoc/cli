//! The service that a class serves.

use js_regex::js_regex;
use link_api::Run;
use link_shared::services::bases_of;
use link_shared::written::before_angles;
use model::ClassInfo;

/// `Orders` of a class that extends `OrdersGrpc.OrdersImplBase`, or the `OrdersGrpcKt.OrdersCoroutineImplBase` of Kotlin.
// port: src/extractors/plugins/shared/grpc-stubs.ts#jvmGrpcService@aee5e7546d57
pub(crate) fn grpc_service<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    bases_of(class, run).find_map(|base| {
        let found = js_regex!(r"(?:^|\.)(\w+)Grpc(?:Kt)?\.(\w+?)(?:Coroutine)?ImplBase$").exec(before_angles(base), 0)?;
        found.get(1).filter(|service| found.get(2) == Some(*service))
    })
}
