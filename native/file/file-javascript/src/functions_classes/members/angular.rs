//! The services and controllers of AngularJS.

use file_tree::Node;
use lookup::LookupMap;

use super::closures::close_over;
use crate::angularjs::{angular_member, AngularMember};
use crate::functions_classes::reader::parse_js_arrow_or_expr;
use crate::index::Index;
use crate::records::Class;

/// What `angular.module("league").service("ClubService", function ($http) { this.load = function … })` registers, as a class of that name.
/// Its members are the methods, so a call through a parameter that the name is injected into finds them, and so does `ng-click="save()"`.
///
// port: src/extractors/plugins/javascript/functions-classes.ts#JavaScriptExtractor.angularClasses@0af1101d19a1
pub(super) fn angular_classes<'t>(index: &Index<'t>) -> Vec<Class<'t>> {
    let mut classes: Vec<Class> = Vec::new();
    let mut places = LookupMap::new();
    for held in index.held_functions() {
        let Some(AngularMember { owner, member, host }) = angular_member(index, held.node) else { continue };
        let mut method = parse_js_arrow_or_expr(index, member, held.node, true, None);
        close_over(index, &mut method, held.node);
        let at = *places.entry(owner.clone()).or_insert(classes.len());
        if at == classes.len() {
            classes.push(registered_as(index, owner, host));
        }
        let methods = &mut classes[at].methods;
        if !methods.iter().any(|known| known.name == method.name) {
            methods.push(method);
        }
    }
    classes
}

fn registered_as<'t>(index: &Index<'t>, name: crate::records::Text<'t>, host: Node<'t>) -> Class<'t> {
    Class { name, is_exported: true, registered: true, line: index.line(host), end_line: index.end_line(host), ..Class::default() }
}
