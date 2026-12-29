//! What reaches a function through a value that is typed, watched, published or called by a contract.

pub mod contract_call;
pub mod event_bus;
pub mod job_event;
pub mod param_type;
pub mod prop_flow;
pub mod provide_inject_typed;
pub mod store_watch;
pub mod subject;
pub mod template_ref;
