use link_api::{Res, Stop};
use link_shared::dispatch::{DispatchCx, DispatchLink};

/// The links of `sql-routine`.
pub fn resolve(_: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Err(Stop::not_written("sql-routine"))
}
