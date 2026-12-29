use link_api::{Res, Stop};
use link_shared::dispatch::{DispatchCx, DispatchLink};

/// The links of `laravel-view`.
pub fn resolve(_: &DispatchCx) -> Res<Vec<DispatchLink>> {
    Err(Stop::not_written("laravel-view"))
}
