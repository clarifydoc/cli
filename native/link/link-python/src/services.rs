//! The service that a class serves.

use js_regex::js_regex;
use link_api::Run;
use link_shared::services::bases_of;
use model::ClassInfo;

/// `Greeter` of `class Greeter(helloworld_pb2_grpc.GreeterServicer)`, or the service that a class is registered with.
// port: src/extractors/plugins/shared/grpc-stubs.ts#pythonGrpcService@206e1708ac14
pub(crate) fn grpc_service<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    let servicer = js_regex!(r"^(?:\w+_pb2_grpc\.)?([A-Z]\w*)Servicer$");
    let stated = bases_of(class, run).find_map(|base| servicer.first_group(base));
    stated.or_else(|| class.grpc_service(run.model()).map(|service| run.text(service)))
}
