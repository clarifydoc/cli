//! What the Java and Kotlin plugin gives the linker.

mod arg_kinds;
mod collection_element;
pub mod dispatch;
mod elements;
pub mod facts;
mod jdk_types;
mod services;

use link_api::{CallHooks, Hooks, ValueOut};
use link_shared::services::{first_service, service_of_iface};
use link_shared::{jvm_library_ancestors, IndexStep, ValueOutTables};

/// What the two languages have alike.
const BOTH: Hooks = Hooks { grpc_service_of: Some(|class, run| first_service(&[services::grpc_service, service_of_iface], class, run)), ..Hooks::NONE };
pub static JAVA: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(arg_kinds::java_type_key),
        value_form: Some(arg_kinds::java_value_form),
        value_supertypes: Some(arg_kinds::value_supertypes),
        refuses_argument: Some(|kind, written, _| arg_kinds::java_refuses(kind, written)),
        handed_arguments: Some(elements::java_handed_arguments),
        library_ancestors: Some(jdk_types::library_ancestors),
        library_member_result: Some(jdk_types::library_member_result),
        library_static_result: Some(jdk_types::library_static_result),
        result_type_hint: Some(arg_kinds::result_type_hint),
        ..CallHooks::NONE
    },
    collection_element_of: Some(collection_element::of_java),
    value_out: &ValueOut { takes: Some(|hop| JAVA_VALUES.takes(hop)), at: Some(|written, hop| JAVA_VALUES.at(written, hop)) },
    ..BOTH
};
pub static KOTLIN: Hooks = Hooks {
    calls: &CallHooks {
        overload_type_key: Some(arg_kinds::kotlin_type_key),
        refuses_argument: Some(|kind, written, _| arg_kinds::kotlin_refuses(kind, written)),
        value_supertypes: Some(arg_kinds::value_supertypes),
        library_ancestors: Some(jvm_library_ancestors),
        result_type_hint: Some(arg_kinds::result_type_hint),
        ..CallHooks::NONE
    },
    collection_element_of: Some(collection_element::of_kotlin),
    value_out: &ValueOut { takes: Some(|hop| KOTLIN_VALUES.takes(hop)), at: Some(|written, hop| KOTLIN_VALUES.at(written, hop)) },
    tuple_elements_of: Some(elements::kotlin_tuple_elements),
    ..BOTH
};

const JOIN: (&str, &[&str]) = ("join", &["CompletableFuture"]);
const GET: (&str, &[&str]) = ("get", &["CompletableFuture", "Future", "Optional", "Provider", "Supplier"]);
const OR_ELSE_THROW: (&str, &[&str]) = ("orElseThrow", &["Optional"]);
const BLOCK: (&str, &[&str]) = ("block", &["Mono"]);

/// No `await`: the value comes out of a future, a `Mono` or an `Optional` through these calls.
static JAVA_VALUES: ValueOutTables = ValueOutTables {
    calls: &[JOIN, GET, OR_ELSE_THROW, BLOCK],
    element_calls: &["get"],
    element_of: |written, _| elements::indexed_element(written),
    index: IndexStep::OfArray,
    ..ValueOutTables::NONE
};
static KOTLIN_VALUES: ValueOutTables = ValueOutTables {
    calls: &[JOIN, GET, OR_ELSE_THROW, BLOCK, ("await", &["Deferred"])],
    members: &[("value", &["Lazy"])],
    element_calls: &["get", "first", "last"],
    element_of: elements::kotlin_indexed_element,
    index: IndexStep::Element,
};
