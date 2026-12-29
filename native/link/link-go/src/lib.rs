//! What the Go plugin gives the linker.

mod collection_element;
mod composed_type;
mod kept_routes;
mod packages;
mod services;
mod structural;

use js_regex::js_regex;
use link_api::{Hooks, PackageRules, StructuralMatch};
use link_shared::written::whole_import_key;
use model::PackageEcosystem;

pub static HOOKS: Hooks = Hooks {
    import_binding_names: Some(packages::import_binding_names),
    package_directory: Some(packages::package_directory),
    // port: src/extractors/plugins/go/package-manifests.ts#goPackageManager.importKey@7ebc3f6ab59d
    packages: &[PackageRules { ecosystem: PackageEcosystem::Go, import_key: whole_import_key }],
    collection_element_of: Some(collection_element::collection_element),
    composed_type_of: Some(composed_type::composed_type),
    structural_match: &StructuralMatch {
        type_key: Some(structural::type_key),
        type_names: Some(structural::type_names),
        package_private: Some(structural::package_private),
    },
    directory_member_name: Some(directory_member_name),
    grpc_service_of: Some(services::grpc_service),
    keep_uncalled_routes: Some(kept_routes::keep_uncalled_routes),
    ..Hooks::NONE
};

/// `save` of one package and `save` of another are two names; only an upper-case one is exported.
// port: src/extractors/plugins/go/manifest.ts#goManifest.directoryMemberName@3952eac1c31a
fn directory_member_name(name: &str) -> bool {
    !js_regex!(r"^\p{Lu}", "u").test(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_that_does_not_begin_with_a_capital_is_the_directorys_own() {
        for (name, own) in [("Transfer", false), ("transfer", true), ("\u{c9}quipe", false), ("_Pass", true), ("", true)] {
            assert_eq!(directory_member_name(name), own, "{name}");
        }
    }
}
