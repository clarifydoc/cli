//! Which service of a contract a class serves: its supertypes say so where the compiler of the contract made them.

use crate::written::before_angles;
use js_regex::js_regex;
use link_api::{GrpcServiceOf, Run};
use model::{says, ClassInfo};

/// The supertypes of a class as they are written, the one it extends first.
// port: src/extractors/plugins/shared/grpc-stubs.ts#basesOf@40efe22a98b9
// port: src/extractors/plugins/shared/thrift-stubs.ts#basesOf@40efe22a98b9
pub fn bases_of<'r, 'm: 'r>(class: &'r ClassInfo, run: &'r Run<'m>) -> impl Iterator<Item = &'m str> + 'r {
    let bases = class.extends.into_iter().chain(class.implements.of(run.model()).iter().copied());
    bases.filter(|base| says(*base)).map(|base| run.text(base))
}

/// `ClubService` of a class that has the `ClubService.Iface` that the Thrift compiler makes as a supertype.
// port: src/extractors/plugins/shared/thrift-stubs.ts#thriftServiceOf@c26990bffb5d
pub fn service_of_iface<'r>(class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    let made = js_regex!(r"(?:^|[.:])([A-Z]\w*)\.(?:Iface|AsyncIface|IAsync)$");
    bases_of(class, run).find_map(|base| made.first_group(before_angles(base)))
}

/// What the first of the functions says that knows a service.
// port: src/extractors/plugins/shared/thrift-stubs.ts#firstService@42ec7ea6689a
pub fn first_service<'r>(of: &[GrpcServiceOf], class: &'r ClassInfo, run: &'r Run) -> Option<&'r str> {
    of.iter().find_map(|service_of| service_of(class, run).filter(|service| !service.is_empty()))
}
