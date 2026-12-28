//! What a function runs through one of its parameters, where the text of a call says what it hands over.

mod clients;
mod dispatch;
mod handed;

pub(super) use clients::handed_client_links;
pub(super) use dispatch::parameter_dispatch_links;
pub(super) use handed::handed_parameter_links;
