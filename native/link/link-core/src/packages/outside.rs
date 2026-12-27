//! The packages that the manifests declare (`src/core/outside-packages.ts`).

use crate::{Cx, Res};
use link_api::Text;
use model::{Language, PackageEcosystem};

/// `keyOfPackage`: how the names of the packages compare.
#[derive(Default)]
pub struct PackageKeys {}

/// `packageKeysIn`
pub(crate) fn keys(_cx: Cx) -> Res<PackageKeys> {
    outside!("outside-packages", 27)
}

impl PackageKeys {
    /// The key of a package. A name without one ends the question: the TypeScript throws there.
    pub fn of(&self, _cx: Cx, _ecosystem: PackageEcosystem, _name: &str) -> Res<Text> {
        outside!("outside-packages", 27)
    }
}

/// `thirdPartyImport`: what `outsidePackageImports` gives.
#[derive(Default)]
pub struct OutsidePackages {}

/// Asked only where the run has read the manifests.
pub(crate) fn outside_packages(_cx: Cx) -> Res<OutsidePackages> {
    outside!("outside-packages", 85)
}

impl OutsidePackages {
    /// Whether an import, or a path the code writes, names a package that a manifest declares and none of the repository.
    pub fn names(&self, _cx: Cx, _source: &str, _language: Language) -> Res<bool> {
        outside!("outside-packages", 85)
    }
}
