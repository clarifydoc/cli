//! The rows that are told: one for each caller, callee and name, with what two that fell together both said.

mod call_columns;
mod callers;
mod dedupe;
mod delegation;
mod folded;
mod functions;
mod live;
mod merged;
mod nested_twins;
mod receiver_type;
#[cfg(test)]
mod tests;
mod type_arguments;

pub(super) use dedupe::rows;
pub(super) use live::live;
pub(super) use merged::merged;

/// What the rows and the steps before them ask of the functions of the project more than once.
#[derive(Default)]
pub(crate) struct Cache {
    functions: functions::Cache,
}
