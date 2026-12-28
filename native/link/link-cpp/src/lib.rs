//! What the C++ plugin gives the linker.

mod arg_kinds;
mod collection_element;
mod packages;
mod services;
mod tuple_elements;
mod value_kinds;

use link_api::{CallHooks, Hooks, PackageRules};
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    packages: &[
        PackageRules { ecosystem: PackageEcosystem::Vcpkg, import_key: packages::include_key },
        PackageRules { ecosystem: PackageEcosystem::Conan, import_key: packages::include_key },
    ],
    calls: &CallHooks {
        overload_type_key: Some(arg_kinds::overload_type_key),
        misfit_checked_param: Some(arg_kinds::misfit_checked_param),
        placeholder_type: Some(arg_kinds::placeholder_type),
        braced_list_type: Some(value_kinds::braced_list_type),
        forwarded_parameter: Some(value_kinds::forwarded_parameter),
        parameter_binding: Some(value_kinds::parameter_binding),
        pointee_const: Some(value_kinds::pointee_const),
        template_argument_kind: Some(value_kinds::template_argument_kind),
        aliased_value: Some(value_kinds::aliased_value),
        // port: src/extractors/plugins/cpp/meta.ts#cppMeta.knownForeignType@8aeeccbc008e
        known_foreign_type: Some(|_| true),
        ..CallHooks::NONE
    },
    collection_element_of: Some(collection_element::collection_element),
    tuple_elements_of: Some(tuple_elements::tuple_elements),
    grpc_service_of: Some(services::grpc_service),
    ..Hooks::NONE
};
