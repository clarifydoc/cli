//! Calls that invoke a value (`src/core/value-flow.ts`), and the types that files take from libraries.

mod bases;
mod callable;
mod function_types;
mod invokes;
mod library;

pub(crate) use callable::FieldCall;
pub(crate) use invokes::{invoke_sites, merged as merged_verdict, FieldInvoke};
pub(crate) use library::library_types;

use crate::name_set::NameSet;
use crate::tables::TypeRef;
use function_types::{FunctionTypes, PackageClasses};
use link_api::{Cached, Run, Text};
use model::{FileId, FunctionInfo};
use std::cell::OnceCell;

/// What the questions of this part have found out. The main loop asks them again, and none of them reads a table that changes
/// after it is made.
#[derive(Default)]
pub struct Cache {
    /// `ctx.callableFieldNames`
    callable_fields: OnceCell<NameSet>,
    /// `memos.callableOwners`
    callable_owners: Cached<FieldCall, Option<TypeRef>>,
    /// `ctx.fnTypeAnswers`
    function_type_answers: Cached<(FileId, Text), bool>,
    /// `ctx.fnTypeDecls`
    function_types: OnceCell<FunctionTypes>,
    /// `ctx.fnTypePackages`
    package_classes: OnceCell<PackageClasses>,
    /// `ctx.parentAt`
    parents: Cached<TypeRef, Option<TypeRef>>,
}

/// Whether some file states how values flow. Nothing is made for them where none does.
// port: src/core/value-flow.ts#hasValueFlowFacts@bade91862f7e
pub(crate) fn has_value_flow_facts(run: &Run) -> bool {
    let model = run.model();
    let flows = |function: &FunctionInfo| function.value_flow.is_some_and(|flow| !flow.is_empty());
    run.files().iter().any(|file| {
        file.module_value_flow.is_some_and(|flow| !flow.is_empty())
            || file.functions.of(model).iter().any(flows)
            || file.classes.of(model).iter().any(|class| class.methods.of(model).iter().any(flows))
    })
}

#[cfg(test)]
mod tests;
