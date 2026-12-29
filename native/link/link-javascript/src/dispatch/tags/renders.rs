use link_api::{Res, Stop};
use link_shared::dispatch::{DispatchCx, DispatchLink};

/// The links of `renders`.
pub fn resolve(_: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Err(Stop::not_written("renders"))
}

/// The links of `renders-open`.
pub fn resolve_open(_: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Err(Stop::not_written("renders-open"))
}
