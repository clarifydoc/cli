//! What the library runs for the action of a view, and which of its bases provides the action.

use crate::dispatch::classes::{Chain, ClassIndex};
use js_regex::js_regex;

/// Whether a base is one of the generic views of the library.
pub fn is_generic_view(base: &str) -> bool {
    js_regex!(r"^(?:ModelViewSet|ReadOnlyModelViewSet|GenericViewSet|GenericAPIView|(?:List|Create|Retrieve|Update|Destroy)ModelMixin|(?:List|Create|Retrieve|Destroy|Update|ListCreate|RetrieveUpdate|RetrieveDestroy|RetrieveUpdateDestroy)APIView)$").test(base)
}

/// What an action of the library and each of its hooks run (`VIEW_CALLS`). Nothing for another name.
pub fn view_calls(name: &str) -> &'static [&'static str] {
    match name {
        "list" => &["get_queryset", "filter_queryset", "paginate_queryset", "get_serializer", "serializer.data", "get_paginated_response"],
        "create" => &["get_serializer", "serializer.is_valid", "perform_create", "serializer.data", "get_success_headers"],
        "retrieve" => &["get_object", "get_serializer", "serializer.data"],
        "update" => &["get_object", "get_serializer", "serializer.is_valid", "perform_update", "serializer.data"],
        "partial_update" => &["update"],
        "destroy" => &["get_object", "perform_destroy"],
        "get_object" => &["get_queryset", "filter_queryset", "check_object_permissions"],
        "get_serializer" => &["get_serializer_class", "get_serializer_context"],
        "perform_create" => &["serializer.save:create"],
        "perform_update" => &["serializer.save:update"],
        _ => &[],
    }
}

/// Whether a base of the library provides an action (`ACTION_BASES`).
fn provides(base: &str, action: &str) -> bool {
    match action {
        "list" => js_regex!(r"^(?:ListModelMixin|(?:List|ListCreate)APIView|(?:ReadOnly)?ModelViewSet)$").test(base),
        "retrieve" => js_regex!(r"^(?:RetrieveModelMixin|Retrieve(?:Update|Destroy|UpdateDestroy)?APIView|(?:ReadOnly)?ModelViewSet)$").test(base),
        "create" => js_regex!(r"^(?:CreateModelMixin|(?:List)?CreateAPIView|ModelViewSet)$").test(base),
        "update" | "partial_update" => js_regex!(r"^(?:UpdateModelMixin|(?:Retrieve)?Update(?:Destroy)?APIView|ModelViewSet)$").test(base),
        "destroy" => js_regex!(r"^(?:DestroyModelMixin|(?:Retrieve|RetrieveUpdate)?DestroyAPIView|ModelViewSet)$").test(base),
        _ => false,
    }
}

/// The action that a generic view of the library runs for a verb, as a list of one.
// port: src/extractors/plugins/python/django/drf.ts#verbAction@7ab784ed07fe
pub fn verb_action(external: &[&str], verb: &str) -> Option<&'static [&'static str]> {
    let actions: &'static [&'static str] = match verb {
        "get" => &["list", "retrieve"],
        "post" => &["create"],
        "put" => &["update"],
        "patch" => &["partial_update"],
        "delete" => &["destroy"],
        _ => &[],
    };
    external.iter().filter(|base| base.ends_with("APIView")).find_map(|base| actions.chunks(1).find(|action| provides(base, action[0])))
}

/// An action of the library that a method hands the request to, and the class of the chain from which it is looked for.
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Called<'r> {
    pub action: &'r str,
    pub from: usize,
}

/// The actions of the library that a method and the methods it calls on the same object run. An action behind `super()` is
/// looked for above the class that says so.
// port: src/extractors/plugins/python/django/drf.ts#actionsCalled@fe4d6faa6d73
pub fn actions_called<'m>(index: &ClassIndex<'_, '_, 'm>, chain: &Chain<'m>, external: &[&str], method: &str) -> Vec<Called<'m>> {
    let run = index.cx.run;
    let mut found: Vec<Called> = Vec::new();
    let mut bodies: Vec<_> = index.declared_along(chain, method, 0).into_iter().collect();
    let mut at = 0;
    while let Some(body) = bodies.get(at).copied() {
        at += 1;
        for call in index.calls_within(chain.classes[body.at], body.function).iter() {
            let Some(own) = js_regex!(r"^(self|super\s*\([^)]*\))\s*\.\s*(\w+)$").exec(run.text(call.name), 0) else { continue };
            let action = own.get(2).unwrap_or_default();
            if action == run.text(body.function.name) {
                continue;
            }
            let from = if own.get(1) == Some("self") { 0 } else { body.at + 1 };
            if let Some(next) = index.declared_along(chain, action, from) {
                if !bodies.iter().any(|seen| std::ptr::eq(seen.function, next.function)) {
                    bodies.push(next);
                }
            }
            let called = Called { action, from };
            if external.iter().any(|base| provides(base, action)) && !found.contains(&called) {
                found.push(called);
            }
        }
    }
    found
}
