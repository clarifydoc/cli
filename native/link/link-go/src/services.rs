//! The service that a type serves.

use js_regex::js_regex;
use link_api::Run;
use model::ClassInfo;

/// `Transfers` of a struct that embeds `pb.UnimplementedTransfersServer`, or the service that a type is registered with.
// port: src/extractors/plugins/shared/grpc-stubs.ts#goGrpcService@27e1108765b2
pub(crate) fn grpc_service<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    let model = run.model();
    let embedded = class.properties.of(model).iter().filter(|field| {
        let markers = field.markers(model).unwrap_or_default().of(model);
        markers.iter().any(|marker| run.text(*marker) == "embedded")
    });
    let stated = embedded.map(|field| run.text(field.r#type.unwrap_or(field.name))).find_map(|written| {
        let bare = written.strip_prefix('*').unwrap_or(written);
        js_regex!(r"(?:^|\.)Unimplemented(\w+)Server$").first_group(bare)
    });
    stated.or_else(|| class.grpc_service(model).map(|service| run.text(service)))
}
