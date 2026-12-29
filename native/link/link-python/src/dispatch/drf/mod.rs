//! The Django REST framework as its two resolvers read it: what the library runs for a view and for a serializer of the project.

mod actions;
mod runs;
mod serializers;

pub use actions::{actions_called, is_generic_view, verb_action, view_calls};
pub use runs::{follow, serializer_runs, Follows, Run as SerializerRun};
pub use serializers::{on_local, Serializers};
