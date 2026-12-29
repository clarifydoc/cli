use link_api::{Res, Stop};
use link_shared::dispatch::{DispatchCx, DispatchLink};

/// The links of `pytest-fixture`.
pub fn resolve(_: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Err(Stop::not_written("pytest-fixture"))
}
