//! What the extraction puts in the facts that only the resolvers of Java and Kotlin read.

use link_api::{Res, Run, Text};
use link_shared::dispatch::read_data;
use model::RouteFact;

/// The kind of the facts that [`AndroidManifest`] reads (`ANDROID_MANIFEST`). They are in files of the Spring XML language.
pub const ANDROID_MANIFEST: &str = "android-manifest";

/// An `AndroidManifest.xml` (`AndroidManifestFact`), without what decides on launch screens: that is a matter of routes.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AndroidManifest {
    /// None for a project whose build file states the namespace instead.
    pub package: Option<Text>,
    pub components: Vec<Component>,
}

/// A component that the platform makes by its name, disabled ones too.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Component {
    /// `activity`, `service`.
    pub tag: Text,
    /// The class as the manifest writes it: `.ui.ClubActivity`.
    pub name: Text,
    pub line: u32,
}

impl AndroidManifest {
    pub fn read(run: &Run, fact: &RouteFact) -> Res<Self> {
        let mut manifest = AndroidManifest::default();
        read_data(run, fact, &mut |data, field| {
            match field {
                "package" => manifest.package = data.text_or_null()?,
                "components" => {
                    manifest.components = data.list(|data| {
                        let mut component = Component { tag: Text::EMPTY, name: Text::EMPTY, line: 0 };
                        data.record(&mut |data, field| {
                            match field {
                                "tag" => component.tag = data.text()?,
                                "name" => component.name = data.text()?,
                                "line" => component.line = data.line()?,
                                _ => data.pass()?,
                            }
                            Ok(())
                        })?;
                        Ok(component)
                    })?;
                }
                _ => data.pass()?,
            }
            Ok(())
        })?;
        Ok(manifest)
    }
}
