//! The service that a class serves.

use js_regex::js_regex;
use link_api::Run;
use link_shared::services::bases_of;
use model::ClassInfo;

/// `Transfers` of a class derived from `league::Transfers::Service`.
// port: src/extractors/plugins/shared/grpc-stubs.ts#cppGrpcService@13d9007f272d
pub(crate) fn grpc_service<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    bases_of(class, run).find_map(|base| js_regex!(r"(?:^|::)(\w+)::Service$").first_group(base))
}
