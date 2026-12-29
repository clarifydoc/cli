//! What the extraction of C# puts in the facts that only its own resolvers read.

use link_api::{Res, Run, Text};
use link_shared::dispatch::read_data;
use model::RouteFact;

/// The kind of the facts that [`AssemblyScan`] reads (`CS_ASSEMBLY_SCAN_FACT`).
pub const ASSEMBLY_SCAN: &str = "cs:assembly-scan";

/// A call that registers all handlers of an assembly (`AssemblyScanFact`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct AssemblyScan {
    /// The library, by its id in the resolver's list.
    pub family: Option<Text>,
    /// The types whose project is scanned. Without one it is the project of the call.
    pub markers: Vec<Text>,
    /// Only the namespace of the marker is scanned.
    pub namespace_only: bool,
}

impl AssemblyScan {
    pub fn read(run: &Run, fact: &RouteFact) -> Res<Self> {
        let mut scan = AssemblyScan::default();
        read_data(run, fact, &mut |data, field| {
            match field {
                "family" => scan.family = Some(data.text()?),
                "markers" => scan.markers = data.list(|marker| marker.text())?,
                "namespaceOnly" => scan.namespace_only = data.boolean()?,
                _ => data.pass()?,
            }
            Ok(())
        })?;
        Ok(scan)
    }
}
